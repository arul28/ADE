import React, { useEffect, useMemo, useState } from "react";
import { useNoticeCornerHeld } from "./toast/cornerNoticeDock";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { CaretRight, ChatCircleText, Check, GitBranch, TerminalWindow, Warning } from "@phosphor-icons/react";
import { useNavigate } from "react-router-dom";
import type { ChatLaunchSnapshot } from "../../../shared/types";
import { chatLaunchProgress, chatLaunchStartedAt, chatLaunchStatusLine, isChatLaunchSucceeded } from "../../../shared/chatLaunch";
import {
  chatLaunchStore,
  dismissChatLaunches,
  getChatLaunchOriginClientId,
  useChatLaunchSelector,
  type ChatLaunchDismissal,
  type ChatLaunchEntry,
} from "../../state/chatLaunchStore";
import { STANDARD_EASE } from "../../lib/motion";
import { cn } from "../ui/cn";
import { cancelChatLaunch } from "../chat/launch/chatLaunchActions";
import { LaneSetupCard } from "../chat/launch/LaneSetupCard";
import { LaunchStageGlyph } from "../chat/launch/stepCardParts";
import { LaunchProgressRail } from "../chat/launch/LaunchProgressRail";
import { useLaunchDurationText } from "../chat/launch/launchClock";
import { LaneIcon } from "../ui/vcsIcons";
import { CloudMark } from "../remoteTargets/cloudBrand";
import { NoticeIcon } from "../ui/notice/NoticeParts";
import { noticeTone, type NoticeTone } from "../ui/notice/noticeTones";
import { ToastCard } from "../ui/notice/ToastCard";

/** A launch's tone on the shared notice palette: failed is red, like every other failure. */
function launchTone(failed: boolean, succeeded: boolean): NoticeTone {
  if (failed) return "error";
  if (succeeded) return "success";
  return "accent";
}

/**
 * The Launches slide-out: this window's new-lane launches whose setup the
 * person is not looking at. A chat pane on screen that shows a launch's setup
 * marks it watched (`watchChatLaunch`); every other launch of this window is
 * listed, local, paired-machine and DAEX Cloud alike, from its first step to
 * its last, whatever its mode (a cloud computer starts every launch in the
 * background). So a foreground chat shows here while another chat or tab is
 * in front, and leaves when its own chat is.
 *
 * Calm by default: one line per launch with a segmented stage rail, expanding
 * to the stage list and its actions on click. It leaves on its own a few
 * seconds after everything it shows has started; a failed launch stays until
 * it is handled or dismissed.
 */

export const CHAT_LAUNCH_SLIDE_OUT_AUTO_DISMISS_MS = 3_000;

/** The launches the slide-out shows, oldest first: this window's, not cancelled, dismissed or watched. */
export function selectSlideOutLaunches(
  entries: Record<string, ChatLaunchEntry>,
  dismissed: Record<string, ChatLaunchDismissal>,
  watched: Record<string, number>,
  originClientId: string,
): ChatLaunchSnapshot[] {
  return Object.values(entries)
    .map((entry) => entry.snapshot)
    .filter((launch) => launch.originClientId === originClientId
      && launch.phase !== "cancelled"
      && !dismissed[launch.launchId]
      && !watched[launch.launchId])
    .sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt));
}

function useSlideOutLaunches(): ChatLaunchSnapshot[] {
  return useChatLaunchSelector(
    (state) => selectSlideOutLaunches(state.entries, state.dismissed, state.watched, getChatLaunchOriginClientId()),
    (a, b) => a.length === b.length && a.every((launch, index) => launch === b[index]),
  );
}

/** Cheap boolean for the app shell: is there anything for the slide-out to show? */
export function useChatLaunchSlideOutVisible(): boolean {
  return useChatLaunchSelector(
    (state) => selectSlideOutLaunches(state.entries, state.dismissed, state.watched, getChatLaunchOriginClientId()).length > 0,
    (a, b) => a === b,
  );
}

/**
 * A CLI launch still on the fetch stage has no lane and no session. Closing
 * the slide-out is the only control in view, so it cancels that launch.
 * Anything past fetch has a lane to delete, and that stays on the row's
 * Cancel button, which asks first.
 */
export function cliFetchDismissCancels(launch: ChatLaunchSnapshot): boolean {
  if (launch.kind !== "cli" || launch.phase !== "running" || launch.laneCreated || launch.sessionId) return false;
  const active = launch.stages.find((stage) => stage.status === "running")
    ?? launch.stages.find((stage) => stage.status === "pending");
  return !active || active.id === "fetch";
}

function slideOutHeadline(launches: ChatLaunchSnapshot[]): string {
  const running = launches.filter((launch) => !isChatLaunchSucceeded(launch) && launch.phase !== "failed").length;
  if (running > 0) return `Setting up ${running} lane${running === 1 ? "" : "s"}…`;
  const ready = launches.filter(isChatLaunchSucceeded).length;
  const failed = launches.filter((launch) => launch.phase === "failed").length;
  return [ready ? `${ready} ready` : null, failed ? `${failed} failed` : null].filter(Boolean).join(" · ") || "Launches";
}

function LaunchElapsed({ launch }: { launch: ChatLaunchSnapshot }) {
  const live = !launch.endedAt && launch.phase !== "failed" && !isChatLaunchSucceeded(launch);
  const text = useLaunchDurationText(chatLaunchStartedAt(launch), launch.endedAt, live);
  return <span className="shrink-0 tabular-nums text-fg/40">{text}</span>;
}

/**
 * One launch. Memoized on the snapshot object: the store keeps every other
 * launch's snapshot identity when one launch moves, so a checkout tick
 * re-renders only the row it belongs to.
 */
const LaunchRow = React.memo(function LaunchRow({ launch }: { launch: ChatLaunchSnapshot }) {
  const navigate = useNavigate();
  const reduceMotion = useReducedMotion();
  const [expanded, setExpanded] = useState(launch.phase === "failed");
  const failed = launch.phase === "failed";
  const succeeded = isChatLaunchSucceeded(launch);
  useEffect(() => {
    if (failed) setExpanded(true);
  }, [failed]);
  const { done, total } = chatLaunchProgress(launch);
  const canOpen = launch.kind === "chat" ? launch.sessionCreated && Boolean(launch.sessionId) : Boolean(launch.sessionId);
  const open = canOpen
    ? () => {
        const params = new URLSearchParams({ laneId: launch.laneId, sessionId: launch.sessionId ?? "" });
        navigate(`/work?${params.toString()}`);
      }
    : null;
  // A lane launch (`ade lanes create --machine cloud`) starts nothing in its lane.
  const KindIcon = launch.kind === "cli" ? TerminalWindow : launch.kind === "lane" ? GitBranch : ChatCircleText;
  const tone = launchTone(failed, succeeded);
  const cloud = launch.cloud != null;
  const cloudRunning = cloud && !failed && !succeeded;
  const statusLine = chatLaunchStatusLine(launch);
  // An ADE Cloud clone's percent in the blue, as on the step card.
  const statusPercent = cloudRunning ? /^(.*) · (\d{1,3}%)$/.exec(statusLine) : null;
  return (
    <li
      data-testid="chat-launch-row"
      data-launch-id={launch.launchId}
      className={cn("px-3 py-2.5 transition-colors", expanded ? "bg-fg/[0.025]" : "hover:bg-fg/[0.03]")}
    >
      <button
        type="button"
        onClick={() => setExpanded((value) => !value)}
        aria-expanded={expanded}
        className="flex w-full min-w-0 flex-col gap-1.5 text-left"
      >
        <span className="flex w-full min-w-0 items-start gap-2.5">
          <span className="relative shrink-0" aria-hidden>
            {cloudRunning ? (
              // The ADE Cloud tile while its computer is made (LaneSetupCard).
              <span className="adec-tile grid h-[22px] w-[22px] place-items-center rounded-[6px] border">
                <CloudMark size={13} bold />
              </span>
            ) : (
              <NoticeIcon tone={tone} size="sm" icon={cloud ? <CloudMark size={13} bold /> : <KindIcon size={13} weight="bold" />} />
            )}
            <span className="absolute -bottom-1 -right-1 grid h-3 w-3 place-items-center rounded-full bg-card">
              {failed ? (
                <LaunchStageGlyph status="failed" size={8} />
              ) : succeeded ? (
                <Check size={7} weight="bold" style={{ color: noticeTone("success").color }} />
              ) : (
                <LaunchStageGlyph status="running" size={9} />
              )}
            </span>
          </span>
          <span className="line-clamp-2 min-w-0 flex-1 text-[12.5px] font-medium leading-snug text-fg" title={launch.title || launch.prompt.text}>
            {launch.title || launch.prompt.text}
          </span>
          <span className="shrink-0 rounded-full border border-fg/[0.09] bg-fg/[0.04] px-1.5 py-px text-[10px] text-muted-fg">
            {launch.kind === "cli" ? "CLI" : launch.kind === "lane" ? "Lane" : "Chat"}
          </span>
          <CaretRight
            size={10}
            weight="bold"
            aria-hidden
            className={cn("mt-1 shrink-0 self-start text-muted-fg/70 transition-transform duration-150", expanded && "rotate-90")}
          />
        </span>
        <span className="flex w-full min-w-0 items-start gap-2 pl-[32px] text-[11px]">
          <span
            className="line-clamp-2 min-w-0 flex-1 leading-snug"
            style={{ color: failed || succeeded ? noticeTone(tone).text : "var(--color-muted-fg)" }}
            data-testid="chat-launch-row-status"
          >
            {statusPercent ? (
              <>
                {statusPercent[1]}
                {" · "}
                <span className="adec-percent tabular-nums">{statusPercent[2]}</span>
              </>
            ) : statusLine}
          </span>
          <LaunchElapsed launch={launch} />
        </span>
        <span className="flex min-w-0 items-center gap-1 pl-[32px] text-[11px] text-muted-fg" title={launch.laneName}>
          <LaneIcon size={10} style={{ color: noticeTone("accent").text }} />
          <span className="min-w-0 truncate">{launch.laneName}</span>
        </span>
        <span className="block w-full pl-[32px]" title={`${done} of ${total} steps`}>
          <LaunchProgressRail stages={launch.stages} cloud={launch.cloud != null} />
        </span>
      </button>
      <AnimatePresence initial={false}>
        {expanded ? (
          <motion.div
            key="stages"
            initial={reduceMotion ? false : { opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: "auto" }}
            exit={reduceMotion ? undefined : { opacity: 0, height: 0 }}
            transition={{ duration: 0.18, ease: STANDARD_EASE }}
            className="overflow-hidden"
          >
            <div className="ml-[32px] mt-2.5 rounded-lg border border-fg/[0.07] bg-fg/[0.03] px-2.5 pt-0.5 pb-1">
              <LaneSetupCard snapshot={launch} variant="compact" showTitle={false} onOpen={open} />
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </li>
  );
});

export function ChatLaunchesSlideOut() {
  const launches = useSlideOutLaunches();
  const anyRunning = launches.some((launch) => launch.phase !== "failed" && !isChatLaunchSucceeded(launch));
  const succeededIds = useMemo(
    () => launches.filter(isChatLaunchSucceeded).map((launch) => launch.launchId),
    [launches],
  );
  const succeededKey = succeededIds.join("|");

  // Once nothing it shows is still setting up, successful rows leave after a
  // short beat; failures stay until handled.
  // Not while the notice corner is held: the row has not been seen yet.
  const cornerHeld = useNoticeCornerHeld();
  useEffect(() => {
    if (cornerHeld || anyRunning || succeededIds.length === 0) return undefined;
    const ids = [...succeededIds];
    const timer = window.setTimeout(() => dismissChatLaunches(ids, "automatic"), CHAT_LAUNCH_SLIDE_OUT_AUTO_DISMISS_MS);
    return () => window.clearTimeout(timer);
    // `succeededKey` stands in for the id list.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [anyRunning, cornerHeld, succeededKey]);

  if (launches.length === 0) return null;
  const hasFailure = launches.some((launch) => launch.phase === "failed");
  const tone: NoticeTone = hasFailure ? "error" : anyRunning ? "accent" : "success";
  return (
    <ToastCard
      testId="chat-launches-slide-out"
      model={{
        tone,
        title: <span data-testid="chat-launches-headline">{slideOutHeadline(launches)}</span>,
        icon: anyRunning ? <LaneIcon size={12} weight="bold" /> : hasFailure ? <Warning size={12} weight="bold" /> : <Check size={12} weight="bold" />,
        content: (
          <ul data-testid="chat-launches-list" className="max-h-[min(60vh,420px)] divide-y divide-fg/[0.07] overflow-y-auto">
            {launches.map((launch) => (
              <LaunchRow key={launch.launchId} launch={launch} />
            ))}
          </ul>
        ),
        closeLabel: "Dismiss launches",
        closeTitle: "Dismiss",
      }}
      onClose={() => {
        for (const launch of launches) {
          if (!cliFetchDismissCancels(launch)) continue;
          void cancelChatLaunch(launch.launchId).catch(() => undefined);
        }
        dismissChatLaunches(launches.map((launch) => launch.launchId));
      }}
    />
  );
}

/** Test seam: what the slide-out would show right now. */
export function currentSlideOutLaunchesForTests(): ChatLaunchSnapshot[] {
  const state = chatLaunchStore.getState();
  return selectSlideOutLaunches(state.entries, state.dismissed, state.watched, getChatLaunchOriginClientId());
}
