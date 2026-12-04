import { desktopToolProductName, workToolDefinition, type DesktopWorkTool } from "../terminals/workTools";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type {
  MacDesktopEventPayload,
  MacDesktopLeaseHolderKind,
  MacDesktopLeaseState,
  MacDesktopRecordingStatus,
  MacDesktopStatus,
  OpenProjectBinding,
} from "../../../shared/types";
import { useAppStore, type WorkSidebarTab } from "../../state/appStore";
import { isWorkLivePreviewDisabled } from "../../state/workLiveCardState";
import { cn } from "../ui/cn";
import { Banner } from "../ui/notice";
import { clearMacDesktopFrame, useMacDesktopFrame } from "../chat/macDesktopFrameStore";
import { H264StreamView } from "../device/H264StreamView";
import { useMacDesktopLiveView } from "../chat/useMacDesktopLiveView";
import { isMacMainDisplay } from "../chat/cloudMacEmbed";
import { CLOUD_MAC_PLACE_PRIORITY, CloudMacScreenPlace } from "../chat/CloudMacEmbedView";
import { useCloudMacEmbed, useCloudMacPictureInPicture, type CloudMacEmbed } from "../chat/useCloudMacEmbed";
import { useAdeCloudLaneForBinding } from "../../state/adeCloudLaneIndex";
import { isAdeAvailable } from "../../lib/adeAvailability";
import { MAC_DESKTOP_LIVE_VIEW_CARD_PRIORITY } from "../chat/macDesktopLiveViewLease";
import { macDesktopErrorText } from "../chat/macDesktopErrorText";
import { closeWorkLiveCardForChat, useChatCompanionUiState } from "../chat/chatCompanionUiState";
import { useSharedDesktopNotice } from "./useSharedDesktopNotice";
import {
  noteFloatingWorkSurfaceShown,
  useWorkSurfaceElementMounted,
  workSurfaceKey,
} from "../../lib/workToolOnScreen";
import { workRuntimeScopeKey } from "../../lib/chatMachineRouting";
import {
  FloatingPlayerShell,
  useCanvasPictureInPicture,
  useFloatingPlayerFrame,
  useFloatingPlayerCapture,
  type FloatingPlayerCapture,
} from "../shared/FloatingPlayer";
import { showToast } from "../app/toast/toastStore";
import { floatingPlayerSourceSize, type FloatingPlayerSize } from "../shared/floatingPlayerLayout";
import { isWorkLivePictureInPictureSupported } from "./workLiveIosPictureInPicture";
import { macDesktopFloatState, workLiveMacDesktopSessionKey, workLiveSource } from "./workLiveCard";
import {
  MAC_DESKTOP_CARD_ON_SCREEN_KEY,
  revokeMacDesktopCardForChat,
  useMacDesktopCardGrant,
} from "./macDesktopCardGrants";
import { readMacDesktopMiniPlayerChoice, writeMacDesktopMiniPlayerChoice } from "./macDesktopMiniPlayerChoice";
import { extractError } from "../../lib/format";

/**
 * The lane's Mac Desktop, floating over the chat.
 *
 * The same player as the floating Apple device (`FloatingPlayerShell`): drag
 * it, resize it from any edge, hover it for Open in pane, picture in picture
 * and Close. At rest it is the picture and an 8px dot, red while the desktop
 * records. Its place and width are kept across restarts.
 *
 * It is not one of the corner card's sources: as one it could not be moved or
 * resized, and it floated over a tools pane that was already showing the
 * desktop. Its rules are its own (`macDesktopFloatState`).
 *
 * The picture is the lane's one decoder when this player holds it (the pane
 * outranks it, see `macDesktopLiveViewLease`), and the last frame from
 * `macDesktopFrameStore` otherwise and underneath, so a handover from the pane
 * never shows a black box.
 */

/** A desktop shape until the first frame reports the display's own size. */
const DESKTOP_FALLBACK: FloatingPlayerSize = { width: 1_600, height: 1_000 };

/**
 * Whether the chat on screen is currently watching the lane's desktop, or
 * holding its input lease — plus the identity of the display itself.
 *
 * The display belongs to the lane, not to one chat, so the player asks the
 * stream status who its viewers are (ids only) and the lease who holds it.
 * Both reads are tolerant of a surface without the namespace. The display key
 * is what the "×" marker is stored under: a stop-and-recreate is a new
 * session, and a lane id could never tell the two apart. The lease holder's
 * kind and the recording flag feed the player's owner tag and red dot.
 * `displayGone` is true only once a read or an event SAID there is no display,
 * never while the answer is pending: it is what the Off state keys on.
 */
function useMacDesktopChatScope(args: {
  enabled: boolean;
  laneId: string | null;
  chatSessionId: string | null;
  runtimePin: OpenProjectBinding | null;
}): {
  viewerChatSessionIds: string[];
  leaseHolderId: string | null;
  leaseHolderKind: MacDesktopLeaseHolderKind | null;
  recording: boolean;
  /** The running recording's start, and whether its demo is being made. */
  capture: MacDesktopCaptureState;
  /** Apply a recording status this player fetched itself (its Stop's answer). */
  noteRecording: (status: MacDesktopRecordingStatus | null | undefined) => void;
  displayKey: string | null;
  /** The lane's display is its Mac's main screen; null until a display is known. */
  mainDisplay: boolean | null;
  displayGone: boolean;
  /** The first read failed, so nothing says which display it is. */
  displayUnread: boolean;
  /** Apply a status this player fetched itself (the Off state's Start). */
  noteStatus: (status: MacDesktopStatus | null | undefined) => void;
} {
  const { enabled, laneId, chatSessionId, runtimePin } = args;
  const [viewerChatSessionIds, setViewerChatSessionIds] = useState<string[]>([]);
  const [lease, setLease] = useState<{ id: string; kind: MacDesktopLeaseHolderKind } | null>(null);
  const [capture, setCapture] = useState<MacDesktopCaptureState>(NO_MAC_CAPTURE);
  const recording = capture.startedAt != null;
  const [displayKey, setDisplayKey] = useState<string | null>(null);
  const [mainDisplay, setMainDisplay] = useState<boolean | null>(null);
  /** The lane copy whose display is gone: never read for the next lane. */
  const [goneCopy, setGoneCopy] = useState<string | null>(null);
  const [displayUnread, setDisplayUnread] = useState(false);
  // Read through a ref so a caller passing a fresh pin object each render cannot
  // re-issue the stream read; only the pin's key is a dependency.
  const pinRef = useRef(runtimePin);
  pinRef.current = runtimePin;
  const pinKey = runtimePin?.key ?? null;
  const copyKey = `${pinKey ?? ""}::${laneId ?? ""}`;
  const displayGone = goneCopy === copyKey;

  useEffect(() => {
    const api = window.ade?.macDesktop;
    if (!enabled || !laneId || !api || !chatSessionId) {
      // Without a chat there is nothing to authorize; skip the reads entirely.
      setViewerChatSessionIds([]);
      setLease(null);
      setCapture(NO_MAC_CAPTURE);
      setDisplayKey(null);
      setGoneCopy(null);
      return undefined;
    }
    let cancelled = false;
    /** An event already said which display there is: the first read is older. */
    let displayTold = false;
    setDisplayUnread(false);
    void api.getStreamStatus?.({ laneId }, pinRef.current)
      .then((status) => {
        if (!cancelled) setViewerChatSessionIds(status?.viewerChatSessionIds ?? []);
      })
      .catch(() => {});
    // The lease and the display are seeded once as well as tracked by event: a
    // chat that already holds the lease, or a display that already exists when
    // this player mounts, gets no event to learn from.
    void api.getStatus?.({ laneId, chatSessionId }, pinRef.current)
      .then((status) => {
        if (cancelled) return;
        setLease(leaseOf(status?.lease));
        setCapture(macCaptureOf(status?.recording));
        if (displayTold) return;
        setDisplayKey(workLiveMacDesktopSessionKey(status?.display));
        setMainDisplay(status?.display ? isMacMainDisplay(status.display) : null);
        if (status) setGoneCopy(status.display ? null : copyKey);
      })
      .catch(() => {
        if (!cancelled) setDisplayUnread(true);
      });
    const unsubscribe = api.onEvent?.((event: MacDesktopEventPayload) => {
      if (
        event.type === "stream-started"
        || event.type === "stream-status"
        || event.type === "stream-stopped"
        || event.type === "stream-error"
      ) {
        if (event.status.laneId === laneId) {
          setViewerChatSessionIds(event.status.viewerChatSessionIds ?? []);
        }
        return;
      }
      if (event.type === "lease-changed" && event.laneId === laneId) {
        setLease(leaseOf(event.lease));
        return;
      }
      if (event.type === "recording-changed" && event.status.laneId === laneId) {
        setCapture(macCaptureOf(event.status));
        return;
      }
      if (event.type === "display-created") {
        if (event.display.laneId === laneId) {
          displayTold = true;
          setDisplayKey(workLiveMacDesktopSessionKey(event.display));
          setMainDisplay(isMacMainDisplay(event.display));
          setGoneCopy(null);
        }
        return;
      }
      if (event.type === "display-destroyed" && event.laneId === laneId) {
        displayTold = true;
        setDisplayKey(null);
        setGoneCopy(copyKey);
        // A recording cannot outlive its display; the stop event may never come.
        // A demo already being made is still being made.
        setCapture((current) => ({ startedAt: null, makingDemo: current.makingDemo }));
        // The picture is of a display that no longer exists; the pane clears
        // the shared frame too, but the player must not depend on the pane
        // being open to stop showing a dead screen.
        clearMacDesktopFrame(laneId);
      }
    }, pinRef.current);
    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, [chatSessionId, copyKey, enabled, laneId, pinKey]);

  const noteStatus = useCallback((status: MacDesktopStatus | null | undefined) => {
    if (!status?.display || status.display.laneId !== laneId) return;
    setDisplayKey(workLiveMacDesktopSessionKey(status.display));
    setMainDisplay(isMacMainDisplay(status.display));
    setGoneCopy(null);
  }, [laneId]);

  const noteRecording = useCallback((status: MacDesktopRecordingStatus | null | undefined) => {
    if (!status || status.laneId !== laneId) return;
    setCapture(macCaptureOf(status));
  }, [laneId]);

  return {
    viewerChatSessionIds,
    leaseHolderId: lease?.id ?? null,
    leaseHolderKind: lease?.kind ?? null,
    recording,
    capture,
    noteRecording,
    displayKey,
    mainDisplay: displayKey ? mainDisplay : null,
    displayGone,
    displayUnread,
    noteStatus,
  };
}

type MacDesktopCaptureState = { startedAt: string | null; makingDemo: boolean };
const NO_MAC_CAPTURE: MacDesktopCaptureState = { startedAt: null, makingDemo: false };

function macCaptureOf(status: MacDesktopRecordingStatus | null | undefined): MacDesktopCaptureState {
  if (!status) return NO_MAC_CAPTURE;
  return {
    // A running recording with no start time still runs; the pill reads 0:00.
    startedAt: status.running === true ? status.startedAt ?? new Date().toISOString() : null,
    makingDemo: status.makingDemo === true,
  };
}

function leaseOf(lease: MacDesktopLeaseState | null | undefined): { id: string; kind: MacDesktopLeaseHolderKind } | null {
  return lease?.holderId ? { id: lease.holderId, kind: lease.holder } : null;
}

type DesktopTool = DesktopWorkTool;

const FLOATING_ICONS: Record<DesktopTool, { Icon: NonNullable<ReturnType<typeof workToolDefinition>>["icon"]; color: string } | null> = {
  "mac-desktop": floatingIcon("mac-desktop"),
  "windows-desktop": floatingIcon("windows-desktop"),
};

function floatingIcon(tool: DesktopTool) {
  const definition = workToolDefinition(tool);
  return definition ? { Icon: definition.icon, color: definition.color } : null;
}

export function MacDesktopMiniPlayer({
  active,
  laneId,
  paneTool,
  tabClosed,
  onEnded,
  chatSessionId,
  sessionLaneId = null,
  runtimePin,
  supported,
  desktopTool = "mac-desktop",
  hostPlatform = null,
  onOpenInPane,
}: {
  /** The Work route is on screen. Everything here is torn down when it is not. */
  active: boolean;
  laneId: string | null;
  /**
   * The chat's OWN lane: null for a lane-less chat, whose tools borrow the
   * pane's fallback lane. Only a chat of the lane gets the default preview.
   */
  sessionLaneId?: string | null;
  /** The tool filling the tools pane, or null when the pane is closed. */
  paneTool: WorkSidebarTab | null;
  /** The person closed the tool's tab with ×: the screen floats only when asked for. */
  tabClosed: boolean;
  /** The lane's display is gone, so that × is over. */
  onEnded: (tool: WorkSidebarTab) => void;
  /** The chat on screen. Only a chat that may see the lane's desktop gets it. */
  chatSessionId: string | null;
  runtimePin: OpenProjectBinding | null;
  /** False once the host said it cannot host a display. */
  supported: boolean;
  /**
   * Which pane tool shows this lane's screen on its host. The floating player
   * is one player for both; this only names it and finds the pane's element.
   * The per-chat preview toggle stays keyed `mac-desktop` on both hosts, so the
   * pane's toggle and this player always read the same marker.
   */
  desktopTool?: DesktopTool;
  /** The lane's machine's platform: a Linux host's screen is "Linux Desktop". */
  hostPlatform?: NodeJS.Platform | null;
  onOpenInPane: () => void;
}) {
  const runtimePinRef = useRef(runtimePin);
  runtimePinRef.current = runtimePin;
  const boundBinding = useAppStore((s) => s.projectBinding);
  const scopeKey = workRuntimeScopeKey(runtimePin, boundBinding);

  const macScope = useMacDesktopChatScope({ enabled: supported, laneId, chatSessionId, runtimePin });
  /**
   * The lane's last desktop frame. A store read, not a feed: whichever surface
   * holds the decoder writes it, so the picture exists even while the pane
   * owns the stream.
   */
  const storedFrame = useMacDesktopFrame(laneId);

  /**
   * When this chat's agent last drove the lane's desktop (or asked to show it),
   * or null. See `macDesktopCardGrants`: an agent in accessibility mode is
   * neither a viewer nor the lease holder, so without this the player never
   * appeared for the chat whose agent was working on the display.
   */
  const grantedAt = useMacDesktopCardGrant(laneId, chatSessionId);
  const granted = Boolean(chatSessionId && grantedAt != null);
  /**
   * On by default, like the floating Apple device: a chat of the lane sees
   * the lane's running display float over it without having watched it or
   * driven it first. The chat's preview toggle and × still turn it off
   * (`dismissed` below), and the Off state stays for a granted chat only.
   */
  const laneDefault = Boolean(laneId && sessionLaneId === laneId && macScope.displayKey != null);
  const authorized = Boolean(
    chatSessionId
    && (
      macScope.viewerChatSessionIds.includes(chatSessionId)
      || macScope.leaseHolderId === chatSessionId
      || granted
      || laneDefault
    ),
  );
  /**
   * The display went away under a player this chat's agent floated: the player
   * stays, says so and offers Start, as the floating Apple player does. Any
   * other player leaves with its display.
   */
  const off = granted && macScope.displayGone;

  // × and the pane's "Show preview when minimized" toggle write the same
  // per-chat marker, so the two can never disagree.
  const companionUi = useChatCompanionUiState(chatSessionId);
  const floated = companionUi.workLiveCardFloating.includes("mac-desktop");
  const dismissed = (tabClosed || isWorkLivePreviewDisabled(companionUi.workLiveCardClosedByTool, "mac-desktop")) && !floated;
  useEffect(() => {
    if (tabClosed && macScope.displayGone) onEnded(desktopTool);
  }, [desktopTool, macScope.displayGone, onEnded, tabClosed]);
  useSharedDesktopNotice({ laneId, runtimePin, tabClosed, displayGone: macScope.displayGone });

  /**
   * The lane's one decoder, held by this player while nobody shows the pane.
   *
   * While the pane is open it outranks the player and this hook is passive; the
   * moment the pane goes away the player is promoted and decodes, so frames
   * keep reaching `macDesktopFrameStore` and the chat stays a stream viewer.
   */
  const wanted = Boolean(
    active
    && laneId
    && chatSessionId
    && authorized
    && !dismissed
    // Nothing to decode: the Off state shows instead.
    && !off
    && supported,
  );
  /** A DAEX Cloud Mac: the same live frame the pane shows (`cloudMacScreen`), never a second video. */
  const cloudLane = useAdeCloudLaneForBinding(runtimePin ?? boundBinding);
  const cloudMacId = cloudLane?.os === "mac" ? cloudLane.instanceId : null;
  const cloudMac = useCloudMacEmbed({
    instanceId: cloudMacId,
    laneId,
    enabled: wanted && desktopTool === "mac-desktop" && macScope.mainDisplay === true && !macScope.displayGone,
  });
  const live = useMacDesktopLiveView({
    laneId,
    runtimePin,
    enabled: wanted && !cloudMac.active && (!cloudMacId || macScope.mainDisplay != null || macScope.displayUnread),
    chatSessionId,
    priority: MAC_DESKTOP_LIVE_VIEW_CARD_PRIORITY,
    // "No picture from the display" holds no encoder; Retry asks again.
    releaseWhenGivenUp: true,
  });
  const decoderPlaying = Boolean(live.url) && live.status === "playing";
  // The pane's own element, by the key it registers under: see `macDesktopFloatState`.
  const paneMounted = useWorkSurfaceElementMounted(laneId ? workSurfaceKey(desktopTool, scopeKey, laneId) : null);

  const { present, visible } = macDesktopFloatState({
    active,
    laneId,
    chatSessionId,
    supported,
    authorized,
    dismissed,
    hasPicture: Boolean(storedFrame) || decoderPlaying || cloudMac.phase === "ready",
    off,
    floated,
    // From the start, not from the address: a re-dial clears the address, and
    // keyed on it the player blinked out and back on every retry. Not once the
    // display is gone: a player nobody floated leaves with it. A player that
    // gave up has let go of the stream and still says so.
    decoding: (live.status !== "idle" || live.gaveUp || cloudMac.phase === "ready" || cloudMac.phase === "error") && !macScope.displayGone,
    paneTool,
    paneMounted,
  });

  const source = useMemo(() => workLiveSource("mac-desktop", {
    browserTab: null,
    appControlSession: null,
    iosSession: null,
    macDesktopFrame: storedFrame ? { ...storedFrame, displayKey: macScope.displayKey } : null,
    macDesktopControl: { leaseHolder: macScope.leaseHolderKind, recording: macScope.recording },
  }), [macScope.displayKey, macScope.leaseHolderKind, macScope.recording, storedFrame]);

  const desktopName = desktopToolProductName(desktopTool, hostPlatform);
  /** The Off state's Start: the same explicit start as the pane's Off card. */
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const noteStatus = macScope.noteStatus;
  const start = useCallback(() => {
    const api = window.ade?.macDesktop;
    if (!api?.start || !laneId) return;
    setStarting(true);
    setStartError(null);
    void api.start({ laneId, chatSessionId }, runtimePinRef.current)
      // The `display-created` event says the same; the answer is not held
      // back behind it.
      .then((status) => noteStatus(status))
      .catch((cause: unknown) => setStartError(
        macDesktopErrorText(extractError(cause), { laneId })
          ?? `${desktopName} did not start.`,
      ))
      .finally(() => setStarting(false));
  }, [chatSessionId, desktopName, laneId, noteStatus]);

  /**
   * × turns the preview off for this chat and ends the agent's float: the
   * agent's next action does not bring it back until the chat's preview
   * toggle is on again. Keyed by the display it was showing.
   */
  const close = useCallback(() => {
    if (!chatSessionId) return;
    closeWorkLiveCardForChat(chatSessionId, "mac-desktop", source.sessionKey ?? laneId ?? "");
    revokeMacDesktopCardForChat(laneId, chatSessionId);
  }, [chatSessionId, laneId, source.sessionKey]);

  // Stop, with this chat's id: the recording is filed under the chat that
  // stops it, and the pane's own Stop sends the same.
  const noteRecording = macScope.noteRecording;
  const stopRecording = useCallback(async () => {
    const api = window.ade?.macDesktop;
    if (!api?.stopRecording || !laneId) return;
    const status = await api.stopRecording(
      { laneId, ...(chatSessionId ? { chatSessionId } : {}) },
      runtimePinRef.current,
    ).catch((cause: unknown) => {
      const message = extractError(cause);
      showToast({
        tone: "error",
        title: "Recording did not stop",
        message: macDesktopErrorText(message, { laneId }) ?? message,
      });
      return null;
    });
    noteRecording(status);
  }, [chatSessionId, laneId, noteRecording]);
  const capture = useFloatingPlayerCapture({
    startedAt: macScope.capture.startedAt,
    makingDemo: macScope.capture.makingDemo,
    stop: stopRecording,
  });

  if (!present || !laneId) return null;
  return (
    <MacDesktopMiniPlayerBox
      laneId={laneId}
      onScreenKey={workSurfaceKey(MAC_DESKTOP_CARD_ON_SCREEN_KEY, scopeKey, laneId)}
      visible={visible}
      live={live}
      cloudMac={cloudMac.active ? cloudMac : null}
      storedFrame={storedFrame?.dataUrl ?? null}
      storedSize={storedFrame ? { width: storedFrame.width, height: storedFrame.height } : null}
      ownerLabel={source.ownerLabel}
      recording={macScope.recording}
      capture={capture}
      off={off}
      desktopTool={desktopTool}
      hostPlatform={hostPlatform}
      starting={starting}
      startError={startError}
      onStart={start}
      onOpenInPane={onOpenInPane}
      onClose={close}
    />
  );
}

function MacDesktopMiniPlayerBox({
  laneId,
  onScreenKey,
  visible,
  live,
  cloudMac,
  storedFrame,
  storedSize,
  ownerLabel,
  recording,
  capture,
  off,
  desktopTool,
  hostPlatform,
  starting,
  startError,
  onStart,
  onOpenInPane,
  onClose,
}: {
  laneId: string;
  desktopTool: DesktopTool;
  hostPlatform: NodeJS.Platform | null;
  /** The `workToolOnScreen` key for this card on this lane and machine. */
  onScreenKey: string;
  /** False while hidden (the pane shows the desktop): mounted, so it keeps its place. */
  visible: boolean;
  live: ReturnType<typeof useMacDesktopLiveView>;
  /** The lane is on a DAEX Cloud Mac: its one live frame is the picture. */
  cloudMac: CloudMacEmbed | null;
  storedFrame: string | null;
  storedSize: FloatingPlayerSize | null;
  ownerLabel: string | null;
  recording: boolean;
  capture: FloatingPlayerCapture | null;
  off: boolean;
  starting: boolean;
  startError: string | null;
  onStart: () => void;
  onOpenInPane: () => void;
  onClose: () => void;
}) {
  const decoderHostRef = useRef<HTMLDivElement | null>(null);
  const canvasPip = useCanvasPictureInPicture(() => decoderHostRef.current?.querySelector("canvas"));
  const cloudMacPip = useCloudMacPictureInPicture(cloudMac?.screen ?? null);
  const pip = cloudMac ? cloudMacPip : canvasPip;
  const stopPip = pip.stop;
  const decoderPlaying = cloudMac ? cloudMac.pictureStatus === "playing" : Boolean(live.url) && live.status === "playing";
  const pictureShown = decoderPlaying || cloudMac?.pageShown === true;
  const noPicture = cloudMac ? cloudMac.gaveUp || cloudMac.phase === "error" : live.gaveUp || live.status === "error";

  const source = floatingPlayerSourceSize(live.dimensions ?? storedSize, DESKTOP_FALLBACK);
  const [initial] = useState(readMacDesktopMiniPlayerChoice);
  const { hostRef, frame, startDrag, startResize } = useFloatingPlayerFrame({
    source,
    initial,
    onCommit: writeMacDesktopMiniPlayerChoice,
    slot: { id: `mac-desktop:${laneId}`, shown: visible && !pip.active },
  });

  // The player lost the decoder (the pane took it back, the player was closed,
  // the display went away): the PiP window would freeze on the last frame.
  useEffect(() => {
    if (pip.active && !live.url && !cloudMac) stopPip();
  }, [cloudMac, live.url, pip.active, stopPip]);

  // `ade ui show floating-mac-desktop` answers "shown" only while this is set.
  const shown = visible || pip.active;
  useLayoutEffect(
    () => (shown ? noteFloatingWorkSurfaceShown(onScreenKey) : undefined),
    [onScreenKey, shown],
  );

  return (
    <FloatingPlayerShell
      hostRef={hostRef}
      frame={frame}
      hidden={!shown}
      icon={FLOATING_ICONS[desktopTool]}
      concealed={pip.active}
      attrPrefix="mac-mini"
      playerId={laneId}
      ariaLabel={`${desktopToolProductName(desktopTool, hostPlatform)}, floating`}
      recording={recording}
      capture={capture}
      onStartDrag={startDrag}
      onStartResize={startResize}
      onOpenInPane={() => {
        stopPip();
        onOpenInPane();
      }}
      onClose={() => {
        stopPip();
        onClose();
      }}
      pip={{
        supported: isWorkLivePictureInPictureSupported() && (!cloudMac || isAdeAvailable(window.ade?.cloud?.macViewPictureInPicture)),
        ready: decoderPlaying,
        onToggle: () => (pip.active ? stopPip() : void pip.enter()),
      }}
      barLeading={ownerLabel ? (
        <span
          data-mac-mini-owner={ownerLabel}
          title={ownerLabel === "you" ? "You have control" : "The agent is driving"}
          className="shrink-0 whitespace-nowrap pl-1.5 pr-0.5 font-sans text-[11px] text-muted-fg"
        >
          {ownerLabel}
        </span>
      ) : null}
    >
      {/*
        The picture does not take input (driving the desktop is the pane's
        Take over), so the whole of it moves the player. A click that does not
        move is nothing; "Open in pane" is on the hover bar.
      */}
      <div
        data-mac-mini-picture=""
        className="absolute inset-0 cursor-grab active:cursor-grabbing"
        onPointerDown={startDrag}
      >
        {storedFrame ? (
          /* The last frame, under the decoder: it is the picture while the pane
             holds the stream, and it covers the new reader's first keyframe
             after a handover. */
          <img
            src={storedFrame}
            alt=""
            aria-hidden="true"
            draggable={false}
            data-mac-mini-poster=""
            className="pointer-events-none absolute inset-0 h-full w-full select-none object-contain"
          />
        ) : null}
        {cloudMac?.screen && cloudMac.phase === "ready" ? (
          // Under the drag layer: the frame itself takes no pointer here.
          <div className={cn("pointer-events-none absolute inset-0", pictureShown ? null : "opacity-0")}>
            <CloudMacScreenPlace screen={cloudMac.screen} priority={CLOUD_MAC_PLACE_PRIORITY.card} />
          </div>
        ) : live.source ? (
          <div ref={decoderHostRef} data-mac-mini-decoder="" className="pointer-events-none absolute inset-0">
            <H264StreamView
              source={live.source}
              reconnectNonce={live.reconnectNonce}
              onStatus={live.onStatus}
              onDimensions={live.onDimensions}
              onCanvas={live.onCanvas}
              className={decoderPlaying ? undefined : "opacity-0"}
            />
          </div>
        ) : null}
        {!pictureShown && !off && noPicture ? (
          /* The stream sent no picture, or failed. Said over the last frame
             too: a still picture must not pass for a live one. */
          <div
            data-mac-mini-no-picture=""
            className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-surface/85 px-4 text-center"
          >
            <p className="font-sans text-[12px] text-fg/85">No picture from the display</p>
            <button
              type="button"
              className={cn(
                "rounded-full border border-border px-3 py-0.5 font-sans text-[11px] text-fg/85",
                "hover:bg-fg/[0.07] hover:text-fg",
              )}
              // The picture moves the player; this button must not.
              onPointerDown={(event) => event.stopPropagation()}
              onClick={cloudMac ? cloudMac.retry : live.restart}
            >
              Retry
            </button>
          </div>
        ) : !storedFrame && !pictureShown && !off ? (
          <p
            data-mac-mini-connecting=""
            className="absolute inset-0 flex items-center justify-center font-sans text-[12px] text-fg/70"
          >
            Connecting video…
          </p>
        ) : null}
      </div>

      {off ? (
        <div
          data-mac-mini-off=""
          className="absolute inset-0 z-[1] flex flex-col items-center justify-center gap-2 bg-surface px-4 text-center"
        >
          <p className="font-sans text-[12px] text-fg/85">
            {`${desktopToolProductName(desktopTool, hostPlatform)} is off`}
          </p>
          <button
            type="button"
            disabled={starting}
            className={cn(
              "rounded-full border border-border px-3 py-0.5 font-sans text-[11px] text-fg/85",
              "hover:bg-fg/[0.07] hover:text-fg disabled:opacity-50",
            )}
            onClick={onStart}
          >
            {starting ? "Starting…" : "Start"}
          </button>
          {startError ? (
            <Banner
              layout="inline"
              model={{
                id: "mac-desktop-mini-start-error",
                tone: "error",
                title: startError,
                report: { surface: "mac_desktop_mini_player_start" },
              }}
            />
          ) : null}
        </div>
      ) : null}
    </FloatingPlayerShell>
  );
}
