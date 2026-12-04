import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  WORK_TOOLS_CONTROL_HINT,
  WORK_TOOLS_MAC_DESKTOP_CONTROL_HINT,
  WORK_TOOLS_NO_DESKTOP_MESSAGE,
  WORK_TOOLS_UNREACHABLE_MESSAGE,
  workToolsUnavailableMessage,
  type WorkToolsLaneState,
  type WorkToolsMacDesktopState,
  type WorkToolsObservation,
} from "../../../shared/types/workTools";
import type { OpenProjectBinding } from "../../../shared/types";
import { H264StreamView } from "../device/H264StreamView";
import { isWebCodecsAvailable, type H264StreamStatus } from "../device/h264StreamPlayer";
import {
  MAC_DESKTOP_TAKEOVER_CURSOR_HIDDEN_CLASS,
  MacDesktopTakeoverCursor,
} from "../chat/MacDesktopTakeoverCursor";
import { createMacDesktopLeaseHeartbeat } from "../chat/macDesktopLease";
import { viewPointToDisplayPoint, type ViewRect } from "../chat/macDesktopGeometry";
import {
  useMacDesktopRealInput,
  type MacDesktopPoint,
} from "../chat/useMacDesktopRealInput";
import { desktopSeatKind } from "../../../shared/desktopSeat";
import { SCREEN_STOP_LABELS, screenStopLoss } from "../chat/macDesktopStopCopy";
import { ScreenStopQuestion } from "../chat/ScreenStopQuestion";
import { cn } from "../ui/cn";
import { Banner } from "../ui/notice";
import { isDesktopWorkTool, type DesktopWorkTool } from "./workTools";
import { createBackoffPoller } from "../../lib/backoffPoller";
import {
  createMacDesktopWebInputSender,
  macDesktopWebApi,
} from "../chat/macDesktopWebStream";
import { useMacDesktopStreamSubscription } from "../chat/useMacDesktopStreamSubscription";
import { extractError } from "../../lib/format";
import { BRAND } from "../../../shared/brand";

export { createMacDesktopStreamSource } from "../chat/macDesktopWebStream";

/**
 * The browser and App Control panes, as seen from a surface that cannot run
 * them.
 *
 * The hosted web client renders the same `WorkSidebar` as the desktop, but its
 * `builtInBrowser` / `appControl` namespaces are stubs — there is no
 * `WebContentsView` in a browser tab and no CDP socket to a local app. The old
 * answer was "Desktop app only", which is true and useless: the thing the user
 * wanted to know is what their desktop is *doing*. This shows exactly that and
 * offers no controls, so nothing here can lie about being interactive.
 *
 * Mac Desktop is the one read-only tool with a live picture: when the host
 * advertises `macDesktopStream` the pane subscribes over the sync socket and
 * decodes the same H.264 the desktop panel plays. When it also advertises
 * `macDesktopControl` the browser can take the lane's input lease and drive the
 * pointer through the same forwarded-input hook the desktop panel uses; the
 * control hint follows the capability rather than claiming control is always
 * elsewhere.
 */

/**
 * Poll interval. There is no generic runtime-event channel to a browser tab —
 * the web client's only push is cr-sqlite changesets, and none of this state is
 * table-backed — so a visible pane polls. Four seconds is slow enough to be
 * free and fast enough that a tab switch on the desktop reads as live.
 */
export const WORK_TOOL_READ_ONLY_POLL_MS = 4_000;

/**
 * The poll while the live picture is playing. Pushes carry the picture, so the
 * poll only refreshes the metadata around it (windows, lease, error) — and a
 * four-second cadence there is a state read and a render the viewer does not
 * need.
 */
export const WORK_TOOL_READ_ONLY_LIVE_POLL_MS = 15_000;

/**
 * Ceiling the poll backs off to while the lane state stops changing. A pane
 * left open on an idle lane costs two reads a minute instead of fifteen;
 * any change, focus or tab-visible event drops it back to the base cadence.
 */
export const WORK_TOOL_READ_ONLY_MAX_POLL_MS = 30_000;

export type WorkToolReadOnlyViewProps = {
  tool: "browser" | "app-control" | DesktopWorkTool;
  laneId: string | null;
  /** The lane's machine. Null: no machine to read, so the view says so. */
  runtimePin: OpenProjectBinding | null;
};

type PreviewState = {
  path: string;
  dataUrl: string | null;
};

export function WorkToolReadOnlyView({ tool, laneId, runtimePin }: WorkToolReadOnlyViewProps): JSX.Element {
  const pinRef = useRef(runtimePin);
  pinRef.current = runtimePin;
  const [state, setState] = useState<WorkToolsLaneState | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [preview, setPreview] = useState<PreviewState | null>(null);
  /**
   * Whether the Mac Desktop canvas has drawn a live frame. While it has, the
   * still fetch is pointless and the state poll can be slow; the panel is the
   * only thing that knows, so it reports the status up.
   */
  const [livePlaying, setLivePlaying] = useState(false);
  /**
   * The last read failed: the machine is unreachable or its brain is
   * restarting. Distinct from a null state, which means no desktop is attached;
   * telling the user to open ADE on their Mac for a dropped connection to a
   * Linux box sends them the wrong way.
   */
  const [unreachable, setUnreachable] = useState(false);
  // Guards against a slow refresh landing after the pane moved to another lane or machine.
  const copyKey = `${runtimePin?.key ?? ""}::${laneId ?? ""}`;
  const requestedCopy = useRef(copyKey);
  requestedCopy.current = copyKey;

  // Serialized last answer, so the poll can tell "nothing changed" (back off,
  // skip the render) from "the lane did something" (poll fast again).
  const lastStateSignature = useRef<string | null>(null);

  /** Resolves to whether the lane state differs from the previous read. */
  const refresh = useCallback(async (): Promise<boolean> => {
    if (!laneId) {
      setState(null);
      setLoaded(true);
      return false;
    }
    const read = window.ade?.workTools?.getLaneState;
    const pin = pinRef.current;
    if (!read || !pin) {
      setState(null);
      setLoaded(true);
      return false;
    }
    try {
      const next = await read(laneId, pin);
      if (requestedCopy.current !== copyKey) return false;
      // Every read is stamped with a fresh `capturedAt`, so it is left out of
      // the comparison; the state is still applied, since the takeover hold
      // reads that stamp.
      const signature = next ? JSON.stringify({ ...next, capturedAt: undefined }) : "null";
      const changed = signature !== lastStateSignature.current;
      lastStateSignature.current = signature;
      setState(next);
      setUnreachable(false);
      return changed;
    } catch {
      if (requestedCopy.current !== copyKey) return false;
      // Keep the last state on screen and retry at the base rate instead of
      // backing off: a failed read is one cheap call, and the pane should come
      // back as soon as the machine does.
      setUnreachable(true);
      return true;
    } finally {
      if (requestedCopy.current === copyKey) setLoaded(true);
    }
  }, [copyKey, laneId]);

  useEffect(() => {
    lastStateSignature.current = null;
    setLoaded(false);
    setState(null);
    setUnreachable(false);
    setPreview(null);
    setLivePlaying(false);
    void refresh();
  }, [refresh]);

  useEffect(() => {
    // Unchanged reads back the poll off to the ceiling; a change, a focus or
    // the tab becoming visible drops it back. A hidden tab does not poll.
    const poller = createBackoffPoller({
      baseMs: livePlaying ? WORK_TOOL_READ_ONLY_LIVE_POLL_MS : WORK_TOOL_READ_ONLY_POLL_MS,
      maxMs: WORK_TOOL_READ_ONLY_MAX_POLL_MS,
      isActive: () => true,
      read: refresh,
    });
    const onFocus = () => poller.kick();
    window.addEventListener("focus", onFocus);
    poller.start();
    return () => {
      poller.stop();
      window.removeEventListener("focus", onFocus);
    };
  }, [refresh, livePlaying]);

  const observation = readOnlyObservation(tool, state);
  const observationPath = observation?.path ?? null;
  // The Mac Desktop pane is the one tool whose watch-only sentence depends on
  // the host: when it advertises takeover, "Control from the desktop" would
  // contradict the button right above it. `supportsMacDesktopControl` is a
  // synchronous hello read, so this costs no state.
  const macDesktopControlAvailable = isDesktopWorkTool(tool)
    && macDesktopWebApi()?.supportsMacDesktopControl?.(runtimePin ?? undefined) === true;

  useEffect(() => {
    if (!observationPath) {
      setPreview(null);
      return;
    }
    // The live picture replaces the still, so a still fetched while it plays is
    // a megabyte of bytes for a frame nobody sees. When playback stops, this
    // effect re-runs and fetches the current frame again.
    if (livePlaying) return;
    // Frames are fetched by path, one at a time, never pushed: a state poll
    // that carried image bytes would multiply every refresh by a megabyte.
    let cancelled = false;
    setPreview((current) => (current?.path === observationPath ? current : { path: observationPath, dataUrl: null }));
    void (async () => {
      const read = window.ade?.workTools?.readObservationPreview;
      const pin = pinRef.current;
      if (!read || !pin) return;
      try {
        const result = await read(observationPath, pin);
        if (cancelled) return;
        setPreview({ path: observationPath, dataUrl: result?.dataUrl ?? null });
      } catch {
        if (!cancelled) setPreview({ path: observationPath, dataUrl: null });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [observationPath, livePlaying]);

  if (!loaded) {
    return <ReadOnlyMessage message="Loading…" />;
  }
  if (!laneId) {
    return <ReadOnlyMessage message="Select a lane to see what its tools are doing." />;
  }
  if (!state) {
    return <ReadOnlyMessage message={unreachable ? WORK_TOOLS_UNREACHABLE_MESSAGE : WORK_TOOLS_NO_DESKTOP_MESSAGE} />;
  }

  return (
    <div className="flex h-full min-h-0 flex-col gap-3 overflow-auto px-3 py-3">
      {tool === "browser" ? <BrowserSummary state={state} /> : null}
      {tool === "app-control" ? <AppControlSummary state={state} /> : null}
      {isDesktopWorkTool(tool) ? (
        <MacDesktopPanel
          laneId={laneId}
          runtimePin={runtimePin}
          macDesktop={state.macDesktop}
          observation={observation}
          dataUrl={preview?.path === observationPath ? preview?.dataUrl ?? null : null}
          stateCapturedAt={state.capturedAt}
          uncertain={unreachable}
          onRefresh={() => void refresh()}
          onLivePlayingChange={setLivePlaying}
        />
      ) : (
        <ObservationFrame
          observation={observation}
          dataUrl={preview?.path === observationPath ? preview?.dataUrl ?? null : null}
        />
      )}
      {unreachable ? <p className="text-[11px] text-amber-300">{WORK_TOOLS_UNREACHABLE_MESSAGE}</p> : null}
      <p className="text-[11px] text-muted-fg">
        {macDesktopControlAvailable ? WORK_TOOLS_MAC_DESKTOP_CONTROL_HINT : WORK_TOOLS_CONTROL_HINT}
      </p>
    </div>
  );
}

/**
 * The frame this pane shows. Mac Desktop's lives on its own slice rather than
 * on a `WorkToolsObservation`, because the desktop's observation carries an id
 * and an element tree the browser's never had; the shape is flattened to the
 * same three fields here so one `ObservationFrame` serves all three tools.
 */
function readOnlyObservation(
  tool: WorkToolReadOnlyViewProps["tool"],
  state: WorkToolsLaneState | null,
): WorkToolsObservation | null {
  if (tool === "browser") return state?.browser?.latestObservation ?? null;
  if (tool === "app-control") return state?.appControl?.latestObservation ?? null;
  const last = state?.macDesktop?.lastObservation ?? null;
  if (!last) return null;
  return { path: last.screenshotPath, capturedAt: last.capturedAt, caption: last.caption };
}

function ReadOnlyMessage({ message }: { message: string }): JSX.Element {
  return (
    <div className="flex h-full items-center justify-center px-4 text-center text-[12px] text-muted-fg">
      {message}
    </div>
  );
}

function BrowserSummary({ state }: { state: WorkToolsLaneState }): JSX.Element {
  const browser = state.browser;
  if (!browser) {
    // `browserUnavailable` says WHY, and only one of its four reasons is "open
    // ADE on your Mac". The wording is shared with the iOS sheet so the two
    // read-only clients cannot drift; an unknown reason falls back to the
    // common case rather than inventing a diagnosis.
    return <ReadOnlyMessage message={workToolsUnavailableMessage(state.browserUnavailable)} />;
  }
  if (!browser.tabs.length) {
    return (
      <p className="text-[12px] text-muted-fg">No browser tabs are open in this lane.</p>
    );
  }
  return (
    <ul className="flex flex-col gap-1.5">
      {browser.tabs.map((tab) => (
        <li
          key={tab.id}
          className="rounded-md border border-border/60 px-2.5 py-2 text-[12px]"
        >
          <div className="flex items-center gap-1.5">
            <span className="truncate font-medium">{tab.title ?? "Untitled tab"}</span>
            {tab.active ? <Badge label="Active" /> : null}
            {tab.recording ? <Badge label="Recording" /> : null}
          </div>
          {tab.url ? (
            <div className="truncate text-[11px] text-muted-fg">{tab.url}</div>
          ) : null}
          {tab.ownerChatSessionId ? (
            <div className="truncate text-[11px] text-muted-fg">
              Claimed by chat {tab.ownerChatSessionId}
            </div>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

function AppControlSummary({ state }: { state: WorkToolsLaneState }): JSX.Element {
  const appControl = state.appControl;
  if (!appControl) {
    return <p className="text-[12px] text-muted-fg">App Control is not driving an app in this lane.</p>;
  }
  return (
    <div className="rounded-md border border-border/60 px-2.5 py-2 text-[12px]">
      <div className="truncate font-medium">{appControl.appName}</div>
      <div className="text-[11px] text-muted-fg">
        {appControl.status} · {appControl.driver}
      </div>
    </div>
  );
}

/**
 * The lane's private macOS screen in the hosted web client: the live picture
 * when the host and this browser can play it, the last still frame otherwise,
 * and — when the host advertises `macDesktopControl` — takeover.
 *
 * Takeover is the desktop panel's interaction transplanted rather than
 * re-invented: the gesture translation, the move coalescing, the keyboard
 * rules and the local cursor glyph all come from `useMacDesktopRealInput` /
 * `MacDesktopTakeoverCursor`, and the coordinate mapping is the shared
 * `macDesktopGeometry`. What is web-specific is only who carries the calls (a
 * sync action instead of IPC) and what ends control: a heartbeat renewal that
 * comes back null, a hidden tab, a closed socket, a stream that stopped, or
 * another controller taking the lease.
 */
function randomControlToken(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function MacDesktopPanel({
  laneId,
  runtimePin,
  macDesktop,
  observation,
  dataUrl,
  stateCapturedAt,
  uncertain,
  onRefresh,
  onLivePlayingChange,
}: {
  laneId: string;
  /** The machine the screen is on: every call goes there. */
  runtimePin: OpenProjectBinding | null;
  macDesktop: WorkToolsMacDesktopState | null;
  observation: WorkToolsObservation | null;
  dataUrl: string | null;
  /** The lane-state read's own clock, for the stale-poll guard below. */
  stateCapturedAt: string | null;
  /** The last read failed, so the window list can be out of date. */
  uncertain: boolean;
  onRefresh: () => void;
  /** True from the first drawn frame until the canvas stops. */
  onLivePlayingChange?: (playing: boolean) => void;
}): JSX.Element {
  const api = macDesktopWebApi();
  const pinRef = useRef(runtimePin ?? undefined);
  pinRef.current = runtimePin ?? undefined;
  // The host half and the browser half are separate answers: a host that
  // advertises the contract but a browser without WebCodecs gets the still
  // frame plus one honest line, not a dead pane.
  const hostSupportsLive = Boolean(
    api?.streamSubscribe
    && api.onStreamRecord
    && api.supportsLiveStream?.(runtimePin ?? undefined) === true,
  );
  const browserSupportsLive = isWebCodecsAvailable();
  const liveSupported = hostSupportsLive && browserSupportsLive;
  // Takeover is its own pair of answers, independent of the stream: a browser
  // without WebCodecs can still click a still frame, and a host that cannot
  // stream can still accept real input.
  const controlSupported = Boolean(
    api?.takeControl
    && api.returnControl
    && api.renewLease
    && api.input
    && api.supportsMacDesktopControl?.(runtimePin ?? undefined) === true,
  );
  const [retryNonce, setRetryNonce] = useState(0);
  const [streamStatus, setStreamStatus] = useState<H264StreamStatus>("connecting");
  const [streamError, setStreamError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmStop, setConfirmStop] = useState(false);
  const confirmStopRef = useRef(confirmStop);
  confirmStopRef.current = confirmStop;
  const nothingOpen = !macDesktop?.windows.length;
  useEffect(() => {
    if (nothingOpen) setConfirmStop(false);
  }, [nothingOpen]);
  const [actionError, setActionError] = useState<string | null>(null);
  /** The derived holder id this tab last took, or null when not controlling. */
  const [controlHolderId, setControlHolderId] = useState<string | null>(null);
  /** One line when control ended on its own; never an error. */
  const [controlNotice, setControlNotice] = useState<string | null>(null);
  const [controlBusy, setControlBusy] = useState(false);
  const [viewRect, setViewRect] = useState<ViewRect>({ left: 0, top: 0, width: 0, height: 0 });
  const [surfaceNode, setSurfaceNode] = useState<HTMLDivElement | null>(null);
  /**
   * The per-tab token the host turns into `web:<connectionId>:<token>`. A
   * fresh mount is a new identity, which is correct: after a socket drop the
   * derived holder id it could renew is gone anyway. Held in a ref rather than
   * a `useMemo` so the lane is part of the identity without pretending the
   * memo body reads it.
   */
  const controllerTokenRef = useRef<{ laneId: string; token: string } | null>(null);
  if (controllerTokenRef.current?.laneId !== laneId) {
    controllerTokenRef.current = { laneId, token: randomControlToken() };
  }
  const controllerToken = controllerTokenRef.current.token;
  /** Guards the lease reconciliation against a poll older than the takeover. */
  const holdingSinceRef = useRef(0);

  // A tool switch or a lane change unmounts the panel; the parent's longer
  // poll and skipped still fetch must not outlive the live picture that
  // justified them.
  useEffect(() => () => onLivePlayingChange?.(false), [onLivePlayingChange]);

  // The stream plumbing is shared with the full pane; only the recovery
  // policy differs. This pane re-dials when a person presses Retry or
  // Reconnect, which is its whole budget, and the hook owns the rest: one
  // subscription per visible tab and per live socket, on the tab's own
  // machine here (the full pane passes the session's pin).
  const { pageVisible, connected, subscriptionId, source } = useMacDesktopStreamSubscription({
    api,
    laneId,
    runtimePin,
    enabled: liveSupported,
    nonce: retryNonce,
  });

  const display = macDesktop?.display ?? null;
  const lease = macDesktop?.lease ?? null;

  /* ── Geometry ────────────────────────────────────────────────────────── */

  /**
   * The picture's own rectangle, the same measurement the desktop panel takes.
   * Overlays and pointer mapping are positioned from it, and the observer is
   * re-pointed when the pane mounts a different surface.
   */
  useEffect(() => {
    const node = surfaceNode;
    if (!node) return undefined;
    const measure = (): void => {
      const rect = node.getBoundingClientRect();
      setViewRect((current) =>
        current.left === rect.left && current.top === rect.top
          && current.width === rect.width && current.height === rect.height
          ? current
          : { left: rect.left, top: rect.top, width: rect.width, height: rect.height });
    };
    measure();
    if (typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    window.addEventListener("scroll", measure, true);
    return () => {
      observer.disconnect();
      window.removeEventListener("scroll", measure, true);
    };
  }, [display?.displayId, surfaceNode]);

  const toDisplayPoint = useCallback((clientX: number, clientY: number): MacDesktopPoint | null => {
    if (!display) return null;
    // The shared letterbox arithmetic, not a second copy: a click landing off
    // the picture by the size of a black band is invisible in a screenshot.
    return viewPointToDisplayPoint({ clientX, clientY, rect: viewRect, display });
  }, [display, viewRect]);

  /* ── Real input, only while this tab holds the lease ──────────────────── */

  // The one web input sender, shared with the full pane: one `macDesktop.input`
  // call per event, `releaseCursor` answered here, and no wire message when the
  // host does not accept input.
  const sendInputCall = useMemo(
    () => (controlSupported ? createMacDesktopWebInputSender({ laneId, runtimePin: pinRef.current ?? null }) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the pin's key, not its object
    [controlSupported, laneId, runtimePin?.key],
  );

  const realInput = useMacDesktopRealInput({
    laneId,
    sessionId: null,
    controllerId: controllerToken,
    enabled: controlHolderId != null,
    toDisplayPoint,
    runtimePin,
    sender: sendInputCall,
    // The desktop deliberately does not post hover moves (the warp floods
    // ScreenCaptureKit and its local glyph is the pointer instead); a remote
    // controller needs the lane's pointer to track, so the same pump is opted
    // in here — one call per frame, latest position only.
    forwardPointerMoves: controlSupported,
    // This tab's screen coordinates are not the host's. The sync host drops
    // `home` either way; omitting it here means a stalled socket never carries
    // a point that would warp the Mac's cursor to a screen it does not have.
    reportCursorHome: false,
  });

  // A refused forwarded event lands in the pane's one error line, which clears
  // with the rest of the control state on hand-back.
  const clearRealInputError = realInput.clearInputError;
  useEffect(() => {
    if (realInput.inputError) setActionError(realInput.inputError);
  }, [realInput.inputError]);

  /* ── Takeover ────────────────────────────────────────────────────────── */

  const heartbeat = useMemo(
    () => createMacDesktopLeaseHeartbeat({
      renew: () => api?.renewLease
        ? api.renewLease({ laneId, controllerId: controllerToken }, pinRef.current)
        : Promise.resolve(null),
      onLost: () => {
        setControlHolderId(null);
        setControlNotice("Control ended.");
      },
    }),
    [api, controllerToken, laneId],
  );

  useEffect(() => {
    if (controlHolderId) heartbeat.start();
    else heartbeat.stop();
  }, [controlHolderId, heartbeat]);

  const endControl = useCallback((notice: string) => {
    heartbeat.stop();
    setControlHolderId(null);
    setControlNotice(notice);
  }, [heartbeat]);

  const returnControl = useCallback(async (): Promise<void> => {
    heartbeat.stop();
    setControlHolderId(null);
    // Input refusals belong to the stretch of control that just ended.
    setActionError(null);
    clearRealInputError();
    if (!api?.returnControl) return;
    try {
      await api.returnControl({ laneId, controllerId: controllerToken }, pinRef.current);
    } catch {
      // The lease is a deadline: a failed hand-back costs at most one TTL, and
      // surfacing it would be a notice about something already self-healing.
    }
  }, [api, clearRealInputError, controllerToken, heartbeat, laneId]);

  const takeControl = useCallback(async () => {
    if (!api?.takeControl) return;
    setControlBusy(true);
    setActionError(null);
    setControlNotice(null);
    try {
      const next = await api.takeControl({
        laneId,
        controllerId: controllerToken,
        controllerLabel: `${BRAND.NAME} Web`,
      }, pinRef.current);
      if (!next) throw new Error("The host did not grant control.");
      holdingSinceRef.current = Date.now();
      setControlHolderId(next.holderId);
    } catch (error) {
      setActionError(extractError(error));
    } finally {
      setControlBusy(false);
    }
  }, [api, controllerToken, laneId]);

  /**
   * A hidden tab or a leaving page hands control back.
   *
   * A hidden tab cannot forward the pointer events that make a takeover
   * useful, so keeping the lease would be holding the lane's input hostage
   * from a surface nobody is looking at. The same effect covers unmount,
   * which is what a tool switch or a lane change does.
   */
  const controlHolderIdRef = useRef<string | null>(null);
  controlHolderIdRef.current = controlHolderId;
  const returnControlRef = useRef(returnControl);
  returnControlRef.current = returnControl;
  const cancelInputRef = useRef(realInput.cancelInput);
  cancelInputRef.current = realInput.cancelInput;
  /**
   * Escape returns the lane, on this tab the same way it does in the desktop
   * pane. Capture phase on `window` so it runs before the surface's key
   * forwarder, which would otherwise type Escape into the app on the Mac.
   * The local half — forget the gesture, stop the pump, free pointer capture —
   * happens inside `cancelInput` and is not awaited: a wedged socket is the
   * usual reason the key was pressed.
   */
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (!controlHolderIdRef.current) return;
      // An open Stop question takes Escape first.
      if (confirmStopRef.current) {
        setConfirmStop(false);
      } else {
        cancelInputRef.current();
        void returnControlRef.current();
      }
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, []);
  useEffect(() => {
    const release = (): void => {
      void returnControlRef.current();
    };
    const onVisibility = (): void => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") release();
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("beforeunload", release);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("beforeunload", release);
      if (controlHolderIdRef.current) release();
    };
  }, []);

  // A reconnect is a new socket, and the derived holder id died with the old
  // one. The host returns the lease on close; dropping the local state keeps
  // the affordance honest until the next hello.
  useEffect(() => {
    if (!controlHolderId || !api?.onConnectionChange) return undefined;
    return api.onConnectionChange((next) => {
      if (!next) void returnControl();
    }, pinRef.current);
  }, [api, controlHolderId, returnControl]);

  // The stream the person was driving ended (encoder stopped, display gone).
  // The lease is not control of a screen nobody can see.
  useEffect(() => {
    if (!controlHolderId || !api?.onStreamEnded) return undefined;
    return api.onStreamEnded((ended) => {
      if (ended.subscriptionId !== subscriptionId) return;
      void returnControl();
    }, pinRef.current);
  }, [api, controlHolderId, returnControl, subscriptionId]);

  // The lease changed hands under this tab — another window took it, or the
  // TTL lapsed and the agent re-armed. A poll captured at or before the
  // takeover is not evidence of either, so it is skipped by its `capturedAt`;
  // the heartbeat is the backstop when the next poll is four seconds away.
  useEffect(() => {
    if (!controlHolderId || !lease) return;
    if (lease.holder === "user" && lease.holderId === controlHolderId) return;
    const capturedAtMs = Date.parse(stateCapturedAt ?? "");
    if (Number.isFinite(capturedAtMs) && capturedAtMs <= holdingSinceRef.current) return;
    endControl("Control ended.");
  }, [controlHolderId, endControl, lease, stateCapturedAt]);

  if (!macDesktop || !macDesktop.supported) {
    return <ReadOnlyMessage message="This machine can't host a lane desktop." />;
  }
  // "Agent driving" vs "You have control" is the same sentence the desktop's
  // strip shows, so the two surfaces cannot describe one lease two ways. This
  // tab's own holder id decides the first case, so the line cannot lag behind
  // the takeover while the four-second poll catches up.
  const leaseLine = controlHolderId
    ? "You have control."
    : lease
      ? (lease.holder === "user"
        ? `Someone has control${lease.holderLabel ? ` · ${lease.holderLabel}` : ""}`
        : `Agent driving${lease.holderLabel ? ` · ${lease.holderLabel}` : ""}`)
      : "Nobody has taken control.";
  // The same answer as a badge beside the name, so who drives reads at a
  // glance. Only this tab's own takeover is "you"; a person holding it from
  // elsewhere is someone else as far as this tab can tell.
  const ownerBadge = controlHolderId
    ? "You have control"
    : lease
      ? (lease.holder === "user" ? "Someone has control" : "Agent driving")
      : null;
  // Optional on the wire: an older host sends no recording, which reads as none.
  const recording = macDesktop.recording?.running === true;

  const runAction = async (action: "start" | "stop") => {
    if (!api) return;
    setBusy(true);
    setActionError(null);
    try {
      if (action === "start") await api.start?.({ laneId }, pinRef.current);
      // A Windows screen has a viewer-allowed stop on either seat, so a
      // watch-only phone or browser tab can always end it (an older host only
      // has the private screen's); macOS keeps the controller stop.
      else if (macDesktop.windowsDesktop && api.stopSeat && api.supportsStopSeat?.(pinRef.current)) await api.stopSeat({ laneId }, pinRef.current);
      else if (macDesktop.windowsDesktop && display?.mode === "virtual" && api.stopPrivate) await api.stopPrivate({ laneId }, pinRef.current);
      else await api.stop?.({ laneId }, pinRef.current);
      onRefresh();
    } catch (error) {
      setActionError(extractError(error));
    } finally {
      setBusy(false);
    }
  };

  if (!display) {
    return (
      <div className="flex flex-col gap-2">
        <p className="text-[12px] text-muted-fg">This lane has no desktop running.</p>
        {api?.start ? (
          <button
            type="button"
            disabled={busy}
            onClick={() => void runAction("start")}
            className="self-start rounded-md border border-border/60 px-2.5 py-1.5 text-[12px] hover:bg-muted/40 disabled:opacity-50"
          >
            {busy ? "Starting…" : "Start desktop"}
          </button>
        ) : null}
        {actionError ? (
          <Banner
            layout="inline"
            model={{
              id: "work-tool-desktop-start-error",
              tone: "error",
              title: actionError,
              report: { surface: "work_tool_desktop_action" },
              dismiss: { onDismiss: () => setActionError(null) },
            }}
          />
        ) : null}
      </div>
    );
  }

  const stream = macDesktop.stream;
  const seat = desktopSeatKind({
    platform: macDesktop.linuxDesktop ? "linux" : macDesktop.windowsDesktop ? "win32" : "darwin",
    display,
    windowsDesktop: macDesktop.windowsDesktop,
  });
  const stopLoss = screenStopLoss({ seat, laneId, windows: macDesktop.windows, uncertain });
  const pictureVisible = source && pageVisible && connected;
  const stillFallbackReason = !liveSupported && hostSupportsLive
    ? "This browser can't play the live view, so this is the latest frame."
    : null;

  return (
    <div className="flex flex-col gap-2">
      <div className="rounded-md border border-border/60 px-2.5 py-2 text-[12px]">
        <div className="flex items-center gap-1.5">
          <span className="truncate font-medium">{display.name}</span>
          {stream?.running ? <Badge label={stream.idle ? "Idle" : "Live"} /> : null}
          {streamError && pictureVisible && streamStatus === "error"
            ? <Badge label="No signal" />
            : null}
          {recording ? <Badge label="Recording" tone="recording" testId="mac-desktop-web-recording" /> : null}
          {ownerBadge ? <Badge label={ownerBadge} testId="mac-desktop-web-owner" /> : null}
        </div>
        <div className="text-[11px] text-muted-fg">
          {display.width} × {display.height} · {display.mode}
        </div>
        <div className="text-[11px] text-muted-fg">{leaseLine}</div>
        <div className="mt-1.5 flex items-center gap-2">
          {/* The takeover control, left of everything else in the strip row:
              it is the one control that changes what the picture means. */}
          {controlSupported ? (
            controlHolderId ? (
              <span
                className="flex shrink-0 items-center gap-1.5 whitespace-nowrap text-[12px] text-amber-200"
                data-testid="mac-desktop-web-takeover-banner"
              >
                You have control
                <button
                  type="button"
                  className="underline underline-offset-2"
                  onClick={() => void returnControl()}
                >
                  Return to agent
                </button>
                <span className="text-[10px] text-muted-fg">Esc</span>
              </span>
            ) : (
              <button
                type="button"
                disabled={controlBusy}
                onClick={() => void takeControl()}
                data-testid="mac-desktop-web-takeover"
                className="rounded-md border border-border/60 px-2 py-1 text-[11px] hover:bg-muted/40 disabled:opacity-50"
              >
                {controlBusy ? "Taking over…" : "Take over"}
              </button>
            )
          ) : null}
          {stream?.running ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => (stopLoss ? setConfirmStop(true) : void runAction("stop"))}
              className="rounded-md border border-border/60 px-2 py-1 text-[11px] hover:bg-muted/40 disabled:opacity-50"
            >
              {busy ? "Stopping…" : "Stop"}
            </button>
          ) : null}
          {pictureVisible && streamStatus !== "playing" ? (
            <button
              type="button"
              onClick={() => setRetryNonce((value) => value + 1)}
              className="rounded-md border border-border/60 px-2 py-1 text-[11px] hover:bg-muted/40"
            >
              {streamStatus === "error" ? "Retry live view" : "Reconnect live view"}
            </button>
          ) : null}
        </div>
        {confirmStop && stopLoss ? (
          <ScreenStopQuestion
            label={SCREEN_STOP_LABELS[seat]}
            loss={stopLoss}
            onKeep={() => setConfirmStop(false)}
            onStop={() => { setConfirmStop(false); void runAction("stop"); }}
          />
        ) : null}
        {controlNotice ? (
          <p
            className="mt-1 text-[11px] text-amber-300"
            data-testid="mac-desktop-web-control-notice"
          >
            {controlNotice}
          </p>
        ) : null}
        {actionError ? (
          <Banner
            layout="inline"
            testId="mac-desktop-web-error"
            style={{ marginTop: 4 }}
            model={{
              id: "mac-desktop-web-error",
              tone: "error",
              title: actionError,
              report: { surface: "mac_desktop_web" },
              dismiss: {
                label: "Dismiss error",
                onDismiss: () => {
                  setActionError(null);
                  clearRealInputError();
                },
              },
            }}
          />
        ) : null}
      </div>

      {/* The display's own aspect ratio, contained — never cropped. This is
          also the takeover surface: pointer capture keeps a click/drag on the
          picture through the host's cursor warp, and while this tab holds the
          lease the OS cursor is hidden and the local glyph is the pointer. */}
      <div
        ref={setSurfaceNode}
        role={controlHolderId ? "application" : undefined}
        tabIndex={controlHolderId ? 0 : -1}
        data-control={controlHolderId ? "user" : "agent"}
        data-testid="mac-desktop-web-surface"
        className={cn(
          "relative w-full overflow-hidden rounded-md border border-border/60 bg-muted/20",
          controlHolderId && MAC_DESKTOP_TAKEOVER_CURSOR_HIDDEN_CLASS,
        )}
        style={{ aspectRatio: `${display.width} / ${display.height}` }}
        onPointerDown={realInput.onPointerDown}
        onPointerUp={realInput.onPointerUp}
        onPointerLeave={realInput.onPointerLeave}
        onPointerMove={realInput.onPointerMove}
        onWheel={realInput.onWheel}
        onKeyDown={realInput.onKeyDown}
        onContextMenu={(event) => {
          if (controlHolderId) event.preventDefault();
        }}
      >
        {pictureVisible ? (
          <H264StreamView
            source={source}
            className="absolute inset-0 h-full w-full"
            onStatus={(status, error) => {
              setStreamStatus(status);
              setStreamError(error);
              onLivePlayingChange?.(status === "playing");
            }}
          />
        ) : null}
        {!pictureVisible || streamStatus !== "playing" ? (
          dataUrl ? (
            <img
              src={dataUrl}
              alt={observation?.caption ?? "Latest captured frame"}
              className="absolute inset-0 h-full w-full object-contain"
            />
          ) : pictureVisible ? (
            <div className="absolute inset-0 flex items-center justify-center text-[11px] text-muted-fg">
              Waiting for the first frame…
            </div>
          ) : null
        ) : null}
        <MacDesktopTakeoverCursor
          feed={realInput.cursorFeed}
          rect={viewRect}
          display={display}
          active={controlHolderId != null}
        />
      </div>
      {stillFallbackReason ? <p className="text-[11px] text-muted-fg">{stillFallbackReason}</p> : null}
      <p className="text-[11px] text-muted-fg">
        {macDesktop.windows.length === 0
          ? "No windows are parked on this desktop."
          : macDesktop.windows.map((window) => window.appName).join(" · ")}
      </p>
    </div>
  );
}

function ObservationFrame({
  observation,
  dataUrl,
}: {
  observation: WorkToolsObservation | null;
  dataUrl: string | null;
}): JSX.Element | null {
  if (!observation) return null;
  return (
    <figure className="m-0 flex flex-col gap-1">
      {dataUrl ? (
        <img
          src={dataUrl}
          alt={observation.caption ?? "Latest captured frame"}
          className="w-full rounded-md border border-border/60"
        />
      ) : (
        <div className="flex h-24 items-center justify-center rounded-md border border-border/60 text-[11px] text-muted-fg">
          Loading frame…
        </div>
      )}
      <figcaption className="truncate text-[11px] text-muted-fg">
        {observation.caption ?? "Latest frame"}
      </figcaption>
    </figure>
  );
}

function Badge({
  label,
  tone = "muted",
  testId,
}: {
  label: string;
  /** `recording` is red with a pulsing dot, as recording reads everywhere else. */
  tone?: "muted" | "recording";
  testId?: string;
}): JSX.Element {
  return (
    <span
      data-testid={testId}
      className={
        tone === "recording"
          ? "inline-flex shrink-0 items-center gap-1 rounded-sm border border-red-400/50 px-1 text-[10px] font-medium text-red-300"
          : "shrink-0 rounded-sm border border-border/60 px-1 text-[10px] font-medium text-muted-fg"
      }
    >
      {tone === "recording" ? (
        <span
          aria-hidden="true"
          className="h-1.5 w-1.5 rounded-full bg-[var(--color-error)] [animation:ade-status-pulse_1.6s_steps(1)_infinite] motion-reduce:animate-none"
        />
      ) : null}
      {label}
    </span>
  );
}
