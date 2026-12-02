import { useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { openChatInWork } from "../../lib/workSessionRequests";

/**
 * A project window's half of the quick prompt: what the pop-up hands it. Main
 * brings this window forward first. A chat opens in Work on its own machine
 * (the pin it was started with); a route (Settings, from the voice setup)
 * opens here. A passive listener: it asks nothing at mount.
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
      navigate(open.route);
    });
  }, [navigate]);
  return null;
}
