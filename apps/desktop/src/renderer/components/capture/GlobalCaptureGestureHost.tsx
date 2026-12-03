import { useCallback, useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";

import type {
  CaptureGestureFailure,
  CaptureGestureShot,
} from "../../../shared/types/captureGesture";
import type { AgentChatFileRef } from "../../../shared/types/chat";
import { useAppStore, selectActiveProjectStateKey, selectWorkViewState } from "../../state/appStore";
import { readStoredProjectRoute } from "../app/projectRouteStorage";
import { filesProjectSessionKey } from "../files/treeHelpers";
import { useEditorGroupsStore } from "../files/v2/editorGroupsStore";
import { supportsCaptureGesturePlatform } from "../../lib/platform";
import { cachedCtoHomeResolution, waitForCtoHomeResolution } from "../../state/ctoHome";
import { composeCurrentViewState, formatCurrentViewState } from "./currentViewState";
import { encodeUtf8Base64 } from "../../lib/base64";
import { Banner } from "../ui/notice/Banner";
import { ViewportOverlayHost } from "../ui/ViewportOverlayHost";
import { planCaptureAttachments } from "./captureGestureDelivery";
import {
  captureGestureBridgeAvailable,
  readCaptureGestureEnabled,
} from "./captureGestureLocalSettings";
import { CaptureFlyIn } from "./CaptureFlyIn";
import { currentBotCaptureTarget, type BotCaptureTarget } from "../bots/botCaptureTarget";
import { useMainScout } from "../bots/useMainScout";
import { isBotsTabRoute } from "../../lib/botsRoute";
import { BRAND } from "../../../shared/brand";

/**
 * The renderer half of the global capture gesture.
 *
 * Mounted once, inside the router and above every tab, because the gesture has
 * to work from wherever the user is — the capture arrives from the main process
 * while ADE is in the BACKGROUND, so nothing that only exists on the CTO tab
 * could receive it.
 *
 * The target is the CTO, or the scout whose page is open (DAEX Scouts,
 * `bots/botCaptureTarget.ts`). The shot is staged as a composer attachment,
 * alongside a structured note about ADE's own view when
 * ADE's own window is what got captured.
 */

function prefersReducedMotion(): boolean {
  if (typeof window === "undefined") return false;
  return window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
}

export function GlobalCaptureGestureHost() {
  const navigate = useNavigate();
  const location = useLocation();
  const [flyIn, setFlyIn] = useState<{ id: number; dataUrl: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const locationRef = useRef(location);
  const mainScout = useMainScout();
  const mainScoutRef = useRef(mainScout);
  mainScoutRef.current = mainScout;
  locationRef.current = location;

  /** Everything the view-state composer needs, read at capture time. */
  const readViewState = useCallback((): string | null => {
    const state = useAppStore.getState();
    const bindingKey = selectActiveProjectStateKey(state);
    const projectRoot = state.project?.rootPath ?? null;
    const workView = projectRoot ? selectWorkViewState(projectRoot)(state) : null;
    const editorSession = projectRoot
      ? useEditorGroupsStore.getState().getSession(filesProjectSessionKey(projectRoot))
      : undefined;
    const activeGroup = editorSession
      ? editorSession.groups[editorSession.activeGroupId]
      : undefined;
    const activeTab = activeGroup?.tabs.find((tab) => tab.id === activeGroup.activeTabId);
    const current = locationRef.current;
    return formatCurrentViewState(composeCurrentViewState({
      route: `${current.pathname}${current.search}${current.hash}`,
      storedRoute: bindingKey ? readStoredProjectRoute(bindingKey) : null,
      projectName: state.project?.displayName ?? null,
      projectRoot,
      selectedLaneId: state.selectedLaneId,
      laneNamesById: Object.fromEntries(state.lanes.map((lane) => [lane.id, lane.name])),
      activeWorkItemId: workView?.activeItemId ?? null,
      openFilePath: activeTab?.path ?? null,
    }));
  }, []);

  /** A scout's page is open: the shot goes to that scout, staged on its home. */
  const deliverToScout = useCallback(async (shot: CaptureGestureShot, target: BotCaptureTarget): Promise<void> => {
    const plan = planCaptureAttachments(shot, readViewState(), encodeUtf8Base64);
    const staged: AgentChatFileRef[] = [];
    try {
      const savedImage = await target.saveTempAttachment({ data: plan.image.data, filename: plan.image.filename });
      staged.push({ path: savedImage.path, type: "image" });
      if (plan.context) {
        const savedContext = await target.saveTempAttachment({ data: plan.context.data, filename: plan.context.filename });
        staged.push({ path: savedContext.path, type: "file" });
      }
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error));
      return;
    }
    for (const attachment of staged) {
      window.dispatchEvent(new CustomEvent("ade:agent-chat:add-attachment", {
        detail: { sessionId: target.sessionId, attachment },
      }));
    }
  }, [readViewState]);

  const deliverToComposer = useCallback(async (shot: CaptureGestureShot): Promise<void> => {
    const ade = window.ade;
    const scout = isBotsTabRoute(locationRef.current.pathname) ? currentBotCaptureTarget() : null;
    if (scout) {
      await deliverToScout(shot, scout);
      return;
    }
    const main = mainScoutRef.current;
    if (main.ctoDeleted) {
      setNotice(`This project has no CTO. Open ${main.scout?.name ?? `a ${BRAND.BOT_NOUN}`} and capture there.`);
      return;
    }
    // The CTO lives on its home machine. Use the page's own resolution of it;
    // without one, open the CTO (which resolves it) rather than guess, because
    // guessing would wake a CTO on whichever machine the tab is bound to.
    const scopeKey = selectActiveProjectStateKey(useAppStore.getState());
    let home = cachedCtoHomeResolution(scopeKey);
    if (!home) {
      if (locationRef.current.pathname !== "/cto") navigate("/cto");
      home = await waitForCtoHomeResolution(scopeKey, 8_000);
    }
    if (!home || home.status !== "resolved") {
      if (locationRef.current.pathname !== "/cto") navigate("/cto");
      setNotice(home?.status === "unreachable"
        ? `The CTO runs on ${home.machineName || "another machine"}, which can't be reached right now.`
        : "The CTO is still opening. Try the capture again in a moment.");
      return;
    }
    const ctoPin = home.pin;
    if (!ctoPin) {
      setNotice("The CTO's computer is not online. Try the capture again when it connects.");
      return;
    }
    const session = await ade?.cto?.ensureSession({}, ctoPin).catch(() => null);
    if (!session?.id) {
      setNotice("The CTO chat is still waking up. Try the capture again in a moment.");
      return;
    }
    // Land the user on the CTO before the chips appear, so the attachment is
    // never staged onto a composer nobody is looking at.
    if (locationRef.current.pathname !== "/cto") navigate("/cto");

    const plan = planCaptureAttachments(shot, readViewState(), encodeUtf8Base64);
    const staged: AgentChatFileRef[] = [];
    try {
      const savedImage = await ade.agentChat.saveTempAttachment({
        // Raw base64, never a data URL: ADE's `connect-src` has no `data:`, so
        // anything that round-trips this through `fetch(dataUrl)` fails.
        data: plan.image.data,
        filename: plan.image.filename,
      }, ctoPin);
      staged.push({ path: savedImage.path, type: "image" });
      if (plan.context) {
        const savedContext = await ade.agentChat.saveTempAttachment({
          data: plan.context.data,
          filename: plan.context.filename,
        }, ctoPin);
        staged.push({ path: savedContext.path, type: "file" });
      }
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error));
      return;
    }

    for (const attachment of staged) {
      // The same event `WorkSidebar` dispatches. NOT `emitFileChip`, which
      // sends neither a sessionId nor an attachment and reaches no composer.
      window.dispatchEvent(new CustomEvent("ade:agent-chat:add-attachment", {
        detail: { sessionId: session.id, attachment },
      }));
    }
  }, [deliverToScout, navigate, readViewState]);

  useEffect(() => {
    // `captureGestureBridgeAvailable()` rather than a property read: the hosted
    // web adapter's fallback proxy FABRICATES a callable namespace for any
    // missing property, so `window.ade.captureGesture` is truthy there and
    // `onShot` would hand back something that is not an unsubscribe function.
    if (!captureGestureBridgeAvailable()) return;
    const bridge = window.ade?.captureGesture;
    if (typeof bridge?.onShot !== "function" || typeof bridge.onFailure !== "function") return;

    const offShot = bridge.onShot((shot) => {
      if (!prefersReducedMotion()) {
        setFlyIn({ id: Date.now(), dataUrl: `data:image/png;base64,${shot.pngBase64}` });
      }
      setNotice(null);
      void deliverToComposer(shot);
    });
    const offFailure = bridge.onFailure((failure: CaptureGestureFailure) => {
      setNotice(failure.message);
    });
    return () => {
      if (typeof offShot === "function") offShot();
      if (typeof offFailure === "function") offFailure();
    };
  }, [deliverToComposer]);

  // Push the stored preference down on mount. The setting lives in this
  // renderer's localStorage, so the main process cannot know whether to run the
  // helper until a window tells it.
  useEffect(() => {
    if (!supportsCaptureGesturePlatform() || !captureGestureBridgeAvailable()) return;
    void window.ade?.captureGesture?.updateSettings({
      enabled: readCaptureGestureEnabled(),
    }).catch(() => {
      // Health is read separately by the settings card; a failed push here is
      // not worth interrupting anyone over.
    });
  }, []);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 6_000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  return (
    <>
      {flyIn ? (
        <CaptureFlyIn
          key={flyIn.id}
          dataUrl={flyIn.dataUrl}
          onDone={() => setFlyIn(null)}
        />
      ) : null}
      {notice ? (
        // Bottom center and above everything: the gesture fires over any
        // surface, including dialogs and context menus.
        <ViewportOverlayHost layer="capture">
          <div
            data-capture-gesture-notice
            style={{
              position: "absolute",
              left: 16,
              right: 16,
              bottom: 24,
              display: "flex",
              justifyContent: "center",
              // The full-width strip must not swallow clicks; the banner takes its own.
              pointerEvents: "none",
            }}
          >
            <Banner
              layout="floating"
              style={{ maxWidth: 560, pointerEvents: "auto" }}
              model={{
                id: "capture-gesture-notice",
                tone: "warning",
                title: notice,
                dismiss: { onDismiss: () => setNotice(null) },
              }}
            />
          </div>
        </ViewportOverlayHost>
      ) : null}
    </>
  );
}
