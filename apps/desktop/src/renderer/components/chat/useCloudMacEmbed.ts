import { useCallback, useEffect, useRef, useState } from "react";
import type { CloudMacViewLink } from "../../../shared/adeCloud";
import { ipcErrorMessage } from "../../lib/format";
import { BRAND } from "../../../shared/brand";
import { isNoMacViewUrl } from "../../../shared/cloudMac";
import type { MacDesktopLiveStatus } from "./macDesktopStrip";
import {
  CLOUD_MAC_EMBED_BAD_LINK,
  CLOUD_MAC_EMBED_REFRESH_LEAD_MS,
  CLOUD_MAC_EMBED_REFRESH_MIN_MS,
  cloudMacEmbedRefreshDelay,
} from "./cloudMacEmbed";

/**
 * What the pane shows for a DAEX Cloud Mac's screen:
 * - `off`: not a Cloud Mac, or no screen to show: the pane's own video, as before.
 * - `loading`: the first link is on its way. The pane's own video stays off.
 * - `ready`: NoMac's viewer in a frame (`link`), watch only unless `link.control`.
 * - `error`: no link, with the reason and a Retry. Never an empty picture.
 * - `fallback`: the account server can't sign a link (an older server): the pane's own video.
 */
export type CloudMacEmbedPhase = "off" | "loading" | "ready" | "error" | "fallback";

export type CloudMacEmbed = {
  phase: CloudMacEmbedPhase;
  /** NoMac's viewer is the pane's picture (or its link is on its way): the pane's own video stays off. */
  active: boolean;
  /** The viewer's state in the words of the pane's own video. */
  pictureStatus: MacDesktopLiveStatus;
  link: CloudMacViewLink | null;
  /** Why there is no link (`error`). */
  error: string | null;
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
};

/**
 * The signed NoMac link for a running DAEX Cloud Mac's screen
 * (`window.ade.cloud.macView`, an account call: no pin, wakes nothing). Watch
 * only by default; `takeOver` asks for a controlling link, `watchOnly` goes
 * back. A link is asked for again a minute before it ends, and a refresh that
 * fails while the shown link still works keeps it and tries again shortly.
 * Control that can't be had goes back to watching, with the reason.
 */
export function useCloudMacEmbed(args: { instanceId: string | null; enabled: boolean }): CloudMacEmbed {
  const { instanceId, enabled } = args;
  const macView = window.ade?.cloud?.macView;
  const active = enabled && Boolean(instanceId);
  // Control belongs to one Mac: the id it was asked for. A new Mac, or a pane
  // that stops showing one, reads as watching in the very render that changes
  // it, so the first link asked for there is never a controlling one.
  const controlKey = active ? instanceId : null;
  const [controlFor, setControlFor] = useState<string | null>(null);
  if (controlFor !== null && controlFor !== controlKey) setControlFor(null);
  const wantControl = controlFor !== null && controlFor === controlKey;
  const controlKeyRef = useRef(controlKey);
  controlKeyRef.current = controlKey;
  const [nonce, setNonce] = useState(0);
  const [link, setLink] = useState<CloudMacViewLink | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [takeOverError, setTakeOverError] = useState<string | null>(null);
  const [fallback, setFallback] = useState(false);
  const [pending, setPending] = useState(false);
  const linkRef = useRef(link);
  linkRef.current = link;

  // A new Mac, or a pane that stops showing one, starts again from watching.
  useEffect(() => {
    setLink(null);
    // The next effect runs before the cleared link renders.
    linkRef.current = null;
    setError(null);
    setTakeOverError(null);
    setFallback(false);
  }, [instanceId, active]);

  useEffect(() => {
    if (!active || !instanceId) return undefined;
    if (!macView) {
      setFallback(true);
      return undefined;
    }
    let cancelled = false;
    let timer: number | undefined;
    const askAgainIn = (ms: number) => {
      timer = window.setTimeout(() => setNonce((value) => value + 1), ms);
    };
    const stop = () => {
      cancelled = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
    // Back from a Take over that failed: the view still on screen is the one wanted.
    const current = linkRef.current;
    if (current && current.control === wantControl && current.expiresAt - Date.now() > CLOUD_MAC_EMBED_REFRESH_LEAD_MS) {
      setPending(false);
      askAgainIn(cloudMacEmbedRefreshDelay(current.expiresAt, Date.now()));
      return stop;
    }
    /** No link to show: control goes back to watching (whose own ask then decides), watching says why. */
    const failed = (message: string) => {
      if (wantControl) {
        setTakeOverError(message);
        setControlFor(null);
        return;
      }
      setLink(null);
      setError(message);
    };
    setPending(true);
    void macView(instanceId, { control: wantControl }).then((next) => {
      if (cancelled) return;
      setPending(false);
      if (next == null) {
        setFallback(true);
        setLink(null);
        return;
      }
      if (!isNoMacViewUrl(next.url)) {
        failed(CLOUD_MAC_EMBED_BAD_LINK);
        return;
      }
      setFallback(false);
      setError(null);
      setLink(next);
      askAgainIn(cloudMacEmbedRefreshDelay(next.expiresAt, Date.now()));
    }, (caught: unknown) => {
      if (cancelled) return;
      setPending(false);
      const shown = linkRef.current;
      // A refresh that failed while the shown link still works (and is the kind asked for): keep it, try again soon.
      if (shown && shown.control === wantControl && shown.expiresAt - Date.now() > CLOUD_MAC_EMBED_REFRESH_MIN_MS) {
        askAgainIn(CLOUD_MAC_EMBED_REFRESH_MIN_MS);
        return;
      }
      failed(ipcErrorMessage(caught) || `${BRAND.NAME} couldn't show the Mac's screen. Try again.`);
    });
    return stop;
  }, [active, instanceId, macView, wantControl, nonce]);

  const takeOver = useCallback(() => {
    setTakeOverError(null);
    setControlFor(controlKeyRef.current);
  }, []);
  const failTakeOver = useCallback((message: string) => {
    setControlFor(null);
    setTakeOverError(message);
  }, []);
  const dismissTakeOverError = useCallback(() => setTakeOverError(null), []);
  const watchOnly = useCallback(() => setControlFor(null), []);
  const retry = useCallback(() => {
    setError(null);
    setNonce((value) => value + 1);
  }, []);

  const phase: CloudMacEmbedPhase = !active ? "off"
    : fallback ? "fallback"
    : link ? "ready"
    : error ? "error"
    : "loading";
  return {
    phase,
    active: phase !== "off" && phase !== "fallback",
    pictureStatus: phase === "ready" ? "playing" : phase === "error" ? "error" : "starting",
    link: phase === "ready" ? link : null,
    error: phase === "error" ? error : null,
    switching: phase === "ready" && pending && link != null && link.control !== wantControl,
    wantsControl: phase === "ready" && wantControl,
    takeOverError,
    dismissTakeOverError,
    takeOver,
    failTakeOver,
    watchOnly,
    retry,
  };
}
