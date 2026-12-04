import type { BrowserWindow } from "electron";
import { IPC } from "../../../shared/ipc";
import type { QuickPromptOpenInMain, QuickPromptOpenInWindow } from "../../../shared/quickPrompt";
import type { OpenProjectBinding } from "../../../shared/types";

export type ProjectWindowOpener = {
  /** The project window an open of this project goes to: the one showing it, else the one in use. */
  windowFor: (projectKey: string | null) => BrowserWindow | null;
  /**
   * Hands a chat, route or link to a project window and brings it forward;
   * false with no window to take it. `projectOf` names the project when that
   * window shows another one, so it opens that first. `beforeShow` runs once a
   * window is sure to take it.
   */
  open: (
    open: QuickPromptOpenInMain,
    projectOf: (projectKey: string) => OpenProjectBinding | null,
    beforeShow?: () => void,
  ) => boolean;
};

/** What the quick prompt and a notch peek open, they open here, the same way. */
export function createProjectWindowOpener(args: {
  projectWindows: () => BrowserWindow[];
  ownerWindow: () => BrowserWindow | null;
  windowKey: (win: BrowserWindow | null) => string | null;
  bringForward: (win: BrowserWindow) => void;
}): ProjectWindowOpener {
  const windowFor = (projectKey: string | null): BrowserWindow | null => {
    const owner = args.ownerWindow();
    if (!projectKey) return owner;
    if (owner && args.windowKey(owner) === projectKey) return owner;
    return args.projectWindows().find((win) => args.windowKey(win) === projectKey) ?? owner;
  };
  return {
    windowFor,
    open(open, projectOf, beforeShow) {
      const target = windowFor(open.projectKey);
      if (!target || target.isDestroyed() || target.webContents.isDestroyed()) return false;
      const project = open.projectKey && args.windowKey(target) !== open.projectKey ? projectOf(open.projectKey) : null;
      beforeShow?.();
      args.bringForward(target);
      target.webContents.send(IPC.quickPromptOpenInWindow, { ...open, project } satisfies QuickPromptOpenInWindow);
      return true;
    },
  };
}
