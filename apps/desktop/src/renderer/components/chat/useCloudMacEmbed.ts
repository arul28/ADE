import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import type { CloudMacViewLink } from "../../../shared/adeCloud";
import { isAdeAvailable } from "../../lib/adeAvailability";
import { cloudMacPageReports, cloudMacScreen, type CloudMacScreen, type CloudMacScreenState } from "./cloudMacScreen";
import type { MacDesktopLiveStatus } from "./macDesktopStrip";

/**
 * What a place shows for a DAEX Cloud Mac's screen:
 * - `off`: not a Cloud Mac, or no screen to show: DAEX's own video, as before.
 * - `loading`: the first link is on its way. DAEX's own video stays off.
 * - `ready`: NoMac's viewer in a frame (`link`), watch only unless `link.control`.
 * - `error`: no link, with the reason and a Retry. Never an empty picture.
 * - `fallback`: the account server can't sign a link (an older server): DAEX's own video.
 */
export type CloudMacEmbedPhase = "off" | "loading" | "ready" | "error" | "fallback";

export type CloudMacEmbed = {
  phase: CloudMacEmbedPhase;
  /** NoMac's viewer is the picture (or its link is on its way): DAEX's own video stays off. */
  active: boolean;
  /** The viewer's state in the words of DAEX's own video: `playing` only while a picture is up. */
  pictureStatus: MacDesktopLiveStatus;
  /** Nothing covers the page: it draws the Mac, or it can't say and may well draw it. */
  pageShown: boolean;
  link: CloudMacViewLink | null;
  /** Why there is no link (`error`). */
  error: string | null;
  /** The page shows no picture and the automatic tries are spent: offer Reconnect. */
  gaveUp: boolean;
  /** A switch between watching and controlling is on its way (the old view stays meanwhile). */
  switching: boolean;
  /** The person has control, or asked for it. False again once it ends for any reason. */
  wantsControl: boolean;
  /** Why the person has no control after Take over; the view they watched stays. */
  takeOverError: string | null;
  dismissTakeOverError: () => void;
  /**
   * Asks for a link that lets the mouse and keyboard reach the Mac. Call it
   * only once the lane's Mac Desktop lease is held, so a controlling link is
   * never shown while the agent still drives.
   */
  takeOver: () => void;
  /** A Take over that couldn't start (the lease was refused): stays watch only and says why. */
  failTakeOver: (message: string) => void;
  /** Back to a watch-only link. */
  watchOnly: () => void;
  retry: () => void;
  /** The Mac's one live frame, for `CloudMacScreenPlace`. Null while `off`. */
  screen: CloudMacScreen | null;
};

const NO_STATE: CloudMacScreenState | null = null;
const noSubscription = () => () => undefined;
const noState = () => NO_STATE;

/**
 * The screen of a running DAEX Cloud Mac (`cloudMacScreen`): one signed NoMac
 * frame per Mac, shared by the pane, full screen and the floating player. Watch
 * only by default; `takeOver` asks for a controlling link, `watchOnly` goes
 * back, and so does a view that took over and goes away. An account call: no
 * pin, and it wakes nothing.
 */
export function useCloudMacEmbed(args: {
  instanceId: string | null;
  /** The Mac's lane: its last frame is filed under it (`macDesktopFrameStore`). */
  laneId: string | null;
  enabled: boolean;
}): CloudMacEmbed {
  const { laneId } = args;
  const instanceId = args.enabled ? args.instanceId : null;
  const screen = useMemo(() => (instanceId ? cloudMacScreen(instanceId) : null), [instanceId]);
  const state = useSyncExternalStore(screen?.subscribe ?? noSubscription, screen?.getState ?? noState);
  /** This view is the one that took over. */
  const tookOver = useRef(false);

  useEffect(() => {
    if (!screen) return undefined;
    const release = screen.hold(laneId);
    return () => {
      if (tookOver.current) screen.setControl(false);
      tookOver.current = false;
      release();
    };
  }, [laneId, screen]);

  const takeOver = useCallback(() => {
    tookOver.current = true;
    screen?.setControl(true, null);
  }, [screen]);
  const failTakeOver = useCallback((message: string) => {
    tookOver.current = false;
    screen?.setControl(false, message);
  }, [screen]);
  const watchOnly = useCallback(() => {
    tookOver.current = false;
    screen?.setControl(false);
  }, [screen]);
  const dismissTakeOverError = useCallback(() => screen?.setTakeOverError(null), [screen]);
  const retry = useCallback(() => screen?.reconnect(), [screen]);

  // A window with no account calls at all shows DAEX's own video from the start.
  const fallback = state?.fallback || !isAdeAvailable(window.ade?.cloud?.macView);
  const phase: CloudMacEmbedPhase = !state ? "off"
    : fallback ? "fallback"
    : state.link ? "ready"
    : state.error ? "error"
    : "loading";
  const ready = phase === "ready" && state != null;
  return {
    phase,
    active: phase !== "off" && phase !== "fallback",
    pictureStatus: phase === "error" || (ready && state.gaveUp) ? "error"
      : ready && (state.live ?? !cloudMacPageReports()) ? "playing"
      : "starting",
    pageShown: ready && state.live !== false && !state.gaveUp,
    link: ready ? state.link : null,
    error: phase === "error" ? state?.error ?? null : null,
    gaveUp: ready && state.gaveUp,
    switching: ready && state.pending && state.link?.control !== state.wantControl,
    wantsControl: ready && state.wantControl,
    takeOverError: state?.takeOverError ?? null,
    dismissTakeOverError,
    takeOver,
    failTakeOver,
    watchOnly,
    retry,
    screen,
  };
}

/** The Mac's own picture-in-picture window, in the shape the floating players use. */
export function useCloudMacPictureInPicture(screen: CloudMacScreen | null): {
  active: boolean;
  enter: () => Promise<void>;
  stop: () => void;
} {
  const active = useSyncExternalStore(screen?.subscribe ?? noSubscription, screen?.getState ?? noState)?.pip === true;
  const enter = useCallback(async () => { await screen?.pictureInPicture(true); }, [screen]);
  const stop = useCallback(() => {
    if (screen?.getState().pip) void screen.pictureInPicture(false);
  }, [screen]);
  useEffect(() => stop, [stop]);
  return { active, enter, stop };
}
