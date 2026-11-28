import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import { WifiSlash } from "@phosphor-icons/react";
import { useAppStore } from "../../state/appStore";
import { useRemoteTargetState } from "../../state/projectMachines";
import { APP_BANNER_PRIORITY, useAppBanner } from "../ui/notice";
import type { FailedFrontSummary } from "../../../shared/types";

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
 * The "Can't reach" banner of a tab on another machine that came to the front
 * from its warm view and whose open then failed: the view stays readable from
 * what it had, and this says why it is not live. A state, so a banner.
 *
 * The preload owns the failed front (`windowBindingChanges.ts`) and this reads
 * it there, so it clears with the next switch, a close or a successful try
 * again, all of which end it in the preload.
 *
 * Shown only while that tab is the one on screen: not under Home or a New
 * Tab, not under the Chats, Browser or Music tabs (`machineTabInFront`).
 * Hidden, it neither shows nor retries, so a reconnect never brings it
 * forward over what is in front.
 */
export function useRemoteOpenFailureBanner({ machineTabInFront }: { machineTabInFront: boolean }): void {
  const remoteOpenFailure = useSyncExternalStore(subscribeFailedFront, readFailedFront, readFailedFront);
  const projectBinding = useAppStore((s) => s.projectBinding);
  const showWelcome = useAppStore((s) => s.showWelcome);
  const isNewTabOpen = useAppStore((s) => s.isNewTabOpen);
  const failedTabOnScreen = !showWelcome && !isNewTabOpen && !machineTabInFront;
  const shownRemoteOpenFailure = remoteOpenFailure && failedTabOnScreen && projectBinding?.kind === "remote"
    && projectBinding.key === remoteOpenFailure.bindingKey
    ? { binding: projectBinding, message: remoteOpenFailure.message }
    : null;
  const retryRemoteOpen = useCallback(() => {
    if (!shownRemoteOpenFailure) return;
    const { targetId, projectId } = shownRemoteOpenFailure.binding;
    void useAppStore.getState().switchRemoteProject(targetId, projectId).catch(() => {});
  }, [shownRemoteOpenFailure]);
  // The machine's link came back on its own (a restarted brain, a network
  // that returned): the open runs again, as Try again does, which clears the
  // banner and reads the view again. Only on a link that was down since the
  // failure and is live now: an open that failed over a link that still reads
  // connected (a stall) waits for the person, so a failing open never loops.
  const failedTargetId = shownRemoteOpenFailure?.binding.targetId ?? null;
  const failedBindingKey = shownRemoteOpenFailure?.binding.key ?? null;
  const failedTargetState = useRemoteTargetState(failedTargetId);
  const failedLinkWentDownRef = useRef<string | null>(null);
  useEffect(() => {
    if (!failedBindingKey) {
      failedLinkWentDownRef.current = null;
      return;
    }
    if (failedTargetState !== "online") {
      failedLinkWentDownRef.current = failedBindingKey;
      return;
    }
    if (failedLinkWentDownRef.current !== failedBindingKey) return;
    failedLinkWentDownRef.current = null;
    retryRemoteOpen();
  }, [failedBindingKey, failedTargetState, retryRemoteOpen]);
  useAppBanner(
    shownRemoteOpenFailure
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
