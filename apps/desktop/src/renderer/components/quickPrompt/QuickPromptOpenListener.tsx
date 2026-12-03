import { useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { navigateToAppTarget, openAdeDeeplink } from "../../lib/openExternal";
import { openChatInWork } from "../../lib/workSessionRequests";

/**
 * A project window's half of the quick prompt: what the pop-up hands it. Main
 * brings this window forward first. A chat opens in Work on its own machine
 * (the pin it was started with); a route or an in-app link opens here, as if
 * clicked here. A passive listener: it asks nothing at mount.
 */
export function QuickPromptOpenListener(): null {
  const navigate = useNavigate();
  useEffect(() => {
    const listen = window.ade?.quickPrompt?.onOpenInWindow;
    if (typeof listen !== "function") return undefined;
    return listen((open) => {
      if (open.kind === "chat") {
        openChatInWork({ chatSessionId: open.sessionId, laneId: open.laneId }, open.pin);
        return;
      }
      if (open.kind === "target") {
        navigateToAppTarget(open.target);
        return;
      }
      if (open.kind === "deeplink") {
        openAdeDeeplink(open.url);
        return;
      }
      navigate(open.route);
    });
  }, [navigate]);
  return null;
}
