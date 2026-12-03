import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type MutableRefObject } from "react";
import { WifiSlash } from "@phosphor-icons/react";
import { useAppStore } from "../../state/appStore";
import { useLinkRoundTripMs, useRemoteConnectionMark, useRemoteTargetPhase } from "../../state/projectMachines";
import { APP_BANNER_PRIORITY, useAppBanner } from "../ui/notice";
import type { FailedFrontSummary } from "../../../shared/types";
import { describeMachineUpdatingShort } from "../../../shared/machineUpdating";
import { useMachineUpdatingVerdict } from "../remoteTargets/useMachineUpdatingState";

let lastFailedFront: FailedFrontSummary | null = null;

/**
 * The preload's failed front (desktop only; the hosted web client has no warm
 * open, so none). The bridge hands back a copy on every read: the same fields
 * keep the same object, as a snapshot must.
 */
function readFailedFront(): FailedFrontSummary | null {
  const front = window.ade?.remoteRuntime?.failedFront?.() ?? null;
  if (!front) {
    lastFailedFront = null;
  } else if (!lastFailedFront || lastFailedFront.bindingKey !== front.bindingKey || lastFailedFront.message !== front.message) {
    lastFailedFront = front;
  }
  return lastFailedFront;
}

function subscribeFailedFront(onChange: () => void): () => void {
  return window.ade?.remoteRuntime?.onFailedFrontChanged?.(() => onChange()) ?? (() => {});
}

/**
 * The open runs again on its own this long after the failure, then after each
 * failed retry; then only Try again. 5 s catches a blip (a brain restart, a
 * network hand-off) before the person reaches for Try again; each gap then
 * triples, so the three cover about a minute of outage and a machine that
 * stays down costs three opens, not a steady stream.
 */
const RETRY_DELAYS_MS = [5_000, 15_000, 45_000] as const;
/**
 * Retries on a sign the link is back, per failure. A fresh round trip counts
 * as a sign, so on a link that never dropped the 30 s maintenance ping alone
 * can use all three within about 90 s: bounded on purpose, so a link that
 * keeps changing never loops.
 */
const LINK_BACK_RETRIES = 3;

/** One failure of one tab's open, from the banner showing until the failed front ends. */
type RetryEpisode = { key: string; timed: number; linkBack: number; linkMark: string | null };

function episodeFor(ref: MutableRefObject<RetryEpisode | null>, key: string): RetryEpisode {
  if (ref.current?.key !== key) ref.current = { key, timed: 0, linkBack: 0, linkMark: null };
  return ref.current;
}

/**
 * What the connection feed says of the machine's link, as one string that
 * changes with any sign it is back: a phase change (a drop or a hold ending),
 * a new connection (a restarted brain, a woken computer), or a fresh round
 * trip on a link that never dropped. `ready`: the link is live. Primitives
 * from the shared feed, so a push that changes none of them renders nothing.
 */
function useLinkBackMark(targetId: string | null): { mark: string; ready: boolean } {
  const phase = useRemoteTargetPhase(targetId);
  const connectionMark = useRemoteConnectionMark(targetId);
  const roundTripMs = useLinkRoundTripMs(targetId);
  return { mark: `${phase}|${connectionMark}|${roundTripMs ?? ""}`, ready: phase === "live" };
}

/**
 * The "Can't reach" banner of a tab on another machine that came to the front
 * from its warm view and whose open then failed: the view stays readable from
 * what it had, and this says why it is not live. A state, so a banner.
 *
 * The preload owns the failed front (`windowBindingChanges.ts`) and this reads
 * it there, so it clears with the next switch, a close or a successful try
 * again, all of which end it in the preload.
 *
 * It recovers by itself: while the tab is on screen the open runs again after
 * `RETRY_DELAYS_MS`, and at once on a sign the link is back (`useLinkBackMark`,
 * at most `LINK_BACK_RETRIES` times); then Try again is left. A retry on its
 * way keeps the banner up, so a failing one does not flash it.
 *
 * Shown only while that tab is the one on screen: not under Home or a New
 * Tab, not under the Chats, Browser or Music tabs (`machineTabInFront`).
 * Hidden, it neither shows nor retries, so a reconnect never brings it
 * forward over what is in front. With no banner it keeps no timer and does
 * not listen to the connection feed.
 */
export function useRemoteOpenFailureBanner({ machineTabInFront }: { machineTabInFront: boolean }): void {
  const remoteOpenFailure = useSyncExternalStore(subscribeFailedFront, readFailedFront, readFailedFront);
  const projectBinding = useAppStore((s) => s.projectBinding);
  const showWelcome = useAppStore((s) => s.showWelcome);
  const isNewTabOpen = useAppStore((s) => s.isNewTabOpen);
  // The failure a retry on its way was started from: the preload ends the
  // failed front as the open starts and sets it again if it fails.
  const [retrying, setRetrying] = useState<FailedFrontSummary | null>(null);
  const retryingRef = useRef(false);
  const failure = remoteOpenFailure ?? retrying;
  const failedTabOnScreen = !showWelcome && !isNewTabOpen && !machineTabInFront;
  const shownRemoteOpenFailure = failure && failedTabOnScreen && projectBinding?.kind === "remote"
    && projectBinding.key === failure.bindingKey
    ? { binding: projectBinding, message: failure.message }
    : null;
  const shownRef = useRef(shownRemoteOpenFailure);
  shownRef.current = shownRemoteOpenFailure;
  const retryRemoteOpen = useCallback(() => {
    const shown = shownRef.current;
    if (!shown || retryingRef.current) return;
    const { key, targetId, projectId } = shown.binding;
    // Read live, not from the last render: a press that left the tab just
    // now (a timer firing before the re-render) has ended its failed front,
    // and a retry must never pull the tab back over it.
    const state = useAppStore.getState();
    if (readFailedFront()?.bindingKey !== key || state.projectBinding?.key !== key || state.isNewTabOpen || state.showWelcome) return;
    const held: FailedFrontSummary = { bindingKey: key, message: shown.message };
    retryingRef.current = true;
    setRetrying(held);
    void useAppStore.getState().switchRemoteProject(targetId, projectId).catch(() => {}).finally(() => {
      retryingRef.current = false;
      setRetrying((now) => (now === held ? null : now));
    });
  }, []);

  const episodeRef = useRef<RetryEpisode | null>(null);
  const shownKey = shownRemoteOpenFailure?.binding.key ?? null;
  // The failure ended (the open landed, or a press or a close replaced it):
  // the next failure starts its schedule anew.
  useEffect(() => {
    if (!remoteOpenFailure && !retrying) episodeRef.current = null;
  }, [remoteOpenFailure, retrying]);

  // The bounded schedule: one timer while the banner shows and no retry is on its way.
  useEffect(() => {
    if (!shownKey || retrying) return undefined;
    const episode = episodeFor(episodeRef, shownKey);
    const delay = RETRY_DELAYS_MS[episode.timed];
    if (delay === undefined) return undefined;
    const timer = setTimeout(() => {
      episode.timed += 1;
      retryRemoteOpen();
    }, delay);
    return () => clearTimeout(timer);
  }, [retryRemoteOpen, retrying, shownKey]);

  // A sign the link is back runs the open at once.
  const failedTargetId = shownRemoteOpenFailure?.binding.targetId ?? null;
  const link = useLinkBackMark(failedTargetId);
  useEffect(() => {
    if (!shownKey) return;
    const episode = episodeFor(episodeRef, shownKey);
    const previous = episode.linkMark;
    episode.linkMark = link.mark;
    if (previous === null || previous === link.mark || !link.ready || retrying) return;
    if (episode.linkBack >= LINK_BACK_RETRIES) return;
    episode.linkBack += 1;
    retryRemoteOpen();
  }, [link.mark, link.ready, retryRemoteOpen, retrying, shownKey]);

  // The machine is installing an update: a wait, not a failure. Calm words
  // and nothing to report; the retries above still bring the tab back.
  // `resolveMachineUpdatingState` fails closed (a refused pairing or sign-in
  // never reads as updating).
  const updating = useMachineUpdatingVerdict(failedTargetId ? { targetId: failedTargetId } : null);
  const machineName = shownRemoteOpenFailure?.binding.runtimeName || "this tab's machine";

  useAppBanner(
    shownRemoteOpenFailure && updating.updating
      ? {
          id: "remote-open-unreachable",
          tone: "info",
          busy: true,
          title: describeMachineUpdatingShort(machineName, updating),
          detail: "Showing what this tab last had until the update finishes.",
          actions: [{ label: "Try again", variant: "secondary", onClick: retryRemoteOpen }],
          report: false,
        }
      : shownRemoteOpenFailure
      ? {
          id: "remote-open-unreachable",
          tone: "warning",
          icon: <WifiSlash size={13} weight="bold" />,
          title: `Can't reach ${shownRemoteOpenFailure.binding.runtimeName || "this tab's machine"}`,
          detail: "Showing what this tab last had until the machine answers.",
          actions: [{ label: "Try again", variant: "secondary", onClick: retryRemoteOpen }],
          // The open's own error goes behind Details and Report, not into the line.
          report: {
            surface: "remote_project_open",
            code: "remote_open_unreachable",
            technicalDetail: shownRemoteOpenFailure.message,
          },
        }
      : null,
    { placement: "docked", priority: APP_BANNER_PRIORITY.project },
  );
}
