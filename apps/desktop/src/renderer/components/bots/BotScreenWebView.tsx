import { useState } from "react";
import type { OpenProjectBinding } from "../../../shared/types";
import { BRAND } from "../../../shared/brand";
import { H264StreamView } from "../device/H264StreamView";
import { isWebCodecsAvailable } from "../device/h264StreamPlayer";
import { macDesktopWebApi } from "../chat/macDesktopWebStream";
import { useMacDesktopWebLiveView } from "../chat/useMacDesktopWebLiveView";

/**
 * A scout's own screen, live, on the hosted web client.
 *
 * The Work tab's desktop pane polls the lane's status and window list and
 * offers Start and takeover, none of which a home serves for a scout's screen
 * over sync. This is the watch half only: the web live view (one subscription
 * per visible tab and socket, keyed on the pin's key, dropped when the tab
 * hides or this unmounts) and the H.264 player. The pin names the home's bots
 * scope, and the web `macDesktop` namespace sends that to the home as
 * `bots.screenSubscribe` / `bots.screenUnsubscribe` / `bots.screenStop`.
 * Watching never starts a screen: a home with none open refuses, and that
 * sentence is what shows.
 */
export function BotScreenWebView({ botId, pin }: { botId: string; pin: OpenProjectBinding }) {
  const live = useMacDesktopWebLiveView({ laneId: botId, runtimePin: pin, enabled: true });
  const api = macDesktopWebApi();
  const supported = api?.supportsLiveStream?.(pin) === true && isWebCodecsAvailable();
  const [stopping, setStopping] = useState(false);
  const [stopError, setStopError] = useState<string | null>(null);

  if (!supported) {
    return (
      <div className="ade-bot-story" data-testid="bot-screen-web-unsupported">
        {isWebCodecsAvailable()
          ? `Its computer needs a ${BRAND.NAME} update to show this screen here.`
          : "This browser can't play the live view."}
      </div>
    );
  }

  const stop = async () => {
    setStopping(true);
    setStopError(null);
    try {
      await api?.stop?.({ laneId: botId }, pin);
    } catch (error) {
      setStopError(error instanceof Error ? error.message : String(error));
    } finally {
      setStopping(false);
    }
  };

  const status = live.status === "playing"
    ? "Live"
    : live.error ?? (live.gaveUp ? "No picture" : "Connecting…");
  return (
    <div className="flex min-h-0 flex-col gap-1.5" data-testid="bot-screen-web-player" data-status={live.status}>
      <div className="relative min-h-[120px] overflow-hidden rounded-md bg-black/80">
        {live.source ? (
          <H264StreamView
            source={live.source}
            onStatus={live.onStatus}
            onDimensions={live.onDimensions}
            onCanvas={live.onCanvas}
            className={live.status === "playing" ? undefined : "opacity-0"}
          />
        ) : null}
      </div>
      <div className="flex items-center gap-2 text-[11px] text-muted-fg">
        <span className="min-w-0 flex-1 truncate" data-testid="bot-screen-web-status" title={status}>{status}</span>
        {live.gaveUp ? (
          <button type="button" className="ade-cto-link" onClick={live.restart}>Reconnect</button>
        ) : null}
        <button type="button" className="ade-cto-link" disabled={stopping} onClick={() => void stop()} data-testid="bot-screen-web-stop">
          {stopping ? "Stopping…" : "Stop screen"}
        </button>
      </div>
      {stopError ? <div className="ade-bot-story" role="alert">{stopError}</div> : null}
    </div>
  );
}
