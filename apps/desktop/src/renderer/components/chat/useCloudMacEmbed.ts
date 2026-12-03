import { useCallback, useEffect, useRef, useState } from "react";
import type { CloudMacViewLink } from "../../../shared/adeCloud";
import { ipcErrorMessage } from "../../lib/format";
import { BRAND } from "../../../shared/brand";
import {
  CLOUD_MAC_EMBED_BAD_LINK,
  CLOUD_MAC_EMBED_REFRESH_MIN_MS,
  cloudMacEmbedRefreshDelay,
  isNoMacViewUrl,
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
  link: CloudMacViewLink | null;
  /** Why there is no link (`error`). */
  error: string | null;
  /** A switch between watching and controlling is on its way (the old view stays meanwhile). */
  switching: boolean;
  /** Asks for a link that lets the mouse and keyboard reach the Mac. */
  takeOver: () => void;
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
 */
export function useCloudMacEmbed(args: { instanceId: string | null; enabled: boolean }): CloudMacEmbed {
  const { instanceId, enabled } = args;
  const macView = window.ade?.cloud?.macView;
  const active = enabled && Boolean(instanceId);
  const [wantControl, setWantControl] = useState(false);
  const [nonce, setNonce] = useState(0);
  const [link, setLink] = useState<CloudMacViewLink | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [fallback, setFallback] = useState(false);
  const [pending, setPending] = useState(false);
  const linkRef = useRef(link);
  linkRef.current = link;

  // A new Mac, or a pane that stops showing one, starts again from watching.
  useEffect(() => {
    setWantControl(false);
    setLink(null);
    setError(null);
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
        setLink(null);
        setError(CLOUD_MAC_EMBED_BAD_LINK);
        return;
      }
      setFallback(false);
      setError(null);
      setLink(next);
      timer = window.setTimeout(() => setNonce((value) => value + 1), cloudMacEmbedRefreshDelay(next.expiresAt, Date.now()));
    }, (caught: unknown) => {
      if (cancelled) return;
      setPending(false);
      const message = ipcErrorMessage(caught) || `${BRAND.NAME} couldn't show the Mac's screen. Try again.`;
      const shown = linkRef.current;
      // A refresh that failed while the shown link still works (and is the kind asked for): keep it, try again soon.
      if (shown && shown.control === wantControl && shown.expiresAt - Date.now() > CLOUD_MAC_EMBED_REFRESH_MIN_MS) {
        timer = window.setTimeout(() => setNonce((value) => value + 1), CLOUD_MAC_EMBED_REFRESH_MIN_MS);
        return;
      }
      setLink(null);
      setError(message);
    });
    return () => {
      cancelled = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [active, instanceId, macView, wantControl, nonce]);

  const takeOver = useCallback(() => setWantControl(true), []);
  const watchOnly = useCallback(() => setWantControl(false), []);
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
    link: phase === "ready" ? link : null,
    error: phase === "error" ? error : null,
    switching: phase === "ready" && pending && link != null && link.control !== wantControl,
    takeOver,
    watchOnly,
    retry,
  };
}
