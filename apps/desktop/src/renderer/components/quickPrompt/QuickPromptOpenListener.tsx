import { useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { isAdeCloudBinding } from "../../../shared/adeCloud/binding";
import type { OpenProjectBinding } from "../../../shared/types";
import { navigateToAppTarget, openAdeDeeplink } from "../../lib/openExternal";
import { openChatInWork } from "../../lib/workSessionRequests";
import { useAppStore } from "../../state/appStore";

/** Puts `project` in front of this window; false when it did not open, or another tab was pressed meanwhile. */
async function showProject(project: OpenProjectBinding): Promise<boolean> {
  const store = useAppStore.getState();
  try {
    if (project.kind === "local") await store.switchProjectToPath(project.rootPath, { skipWorktreeGate: true });
    else if (isAdeCloudBinding(project)) {
      await store.openAdeCloudProject({
        accountProjectId: project.projectId,
        displayName: project.displayName,
        gitOriginUrl: project.gitOriginUrl,
        iconDataUrl: project.iconDataUrl,
      });
    } else await store.switchRemoteProject(project.targetId, project.projectId);
  } catch {
    // The store shows why the project didn't open.
    return false;
  }
  return useAppStore.getState().projectBinding?.key === project.key;
}

/**
 * A project window's half of the quick prompt: what the pop-up hands it. Main
 * brings this window forward first. What belongs to a project this window
 * does not show (`project`: one picked in the pop-up) opens that project
 * first. A chat opens in Work on its own machine (the pin it was started
 * with); a route or an in-app link opens here, as if clicked here. A passive
 * listener: it asks nothing at mount.
 */
export function QuickPromptOpenListener(): null {
  const navigate = useNavigate();
  useEffect(() => {
    const listen = window.ade?.quickPrompt?.onOpenInWindow;
    if (typeof listen !== "function") return undefined;
    return listen((open) => {
      void (async () => {
        if (open.project && !(await showProject(open.project))) return;
        if (open.kind === "chat") {
          openChatInWork({ chatSessionId: open.sessionId, laneId: open.laneId }, open.pin);
        } else if (open.kind === "target") {
          navigateToAppTarget(open.target);
        } else if (open.kind === "deeplink") {
          openAdeDeeplink(open.url);
        } else {
          navigate(open.route);
        }
      })();
    });
  }, [navigate]);
  return null;
}
