import { Copy, DownloadSimple, FolderSimpleDashed, ImageSquare, PencilSimple, PushPin, PushPinSlash, Textbox } from "@phosphor-icons/react";

import { resolveOpenInTarget } from "../../../shared/editorTargets";
import type { OpenProjectBinding } from "../../../shared/types";
import type { ContextMenuEntry } from "../ui/ContextMenu";
import type { CloneLocallyTarget } from "./CloneLocallyDialog";
import type { ProjectIconDialogTarget } from "./ProjectIconDialog";
import { isMacPlatform } from "../../lib/platform";
import { isAdeAvailable } from "../../lib/adeAvailability";
import { BRAND } from "../../../shared/brand";

/** A project as both right-click menus (the tab and the start page) see it. */
export type ProjectMenuProject = {
  rootPath: string;
  displayName: string;
  binding: OpenProjectBinding | null;
  /** False when this machine's checkout is missing on disk. */
  available: boolean;
  /** Null when the project is not in the recents list. */
  pinned: boolean | null;
  /** The host's latest icon, for a project on another machine. */
  hostIconDataUrl: string | null;
  /** Set when the project has no checkout here and a git origin to clone. */
  cloneTarget: CloneLocallyTarget | null;
  /** The name the project shows (its display name), when it differs from `displayName`. */
  shownName?: string | null;
  /** The copy's git origin: a project with one has an account-wide name. */
  gitOriginUrl?: string | null;
};

function folderNameOf(rootPath: string): string {
  return rootPath.split(/[\\/]/u).filter(Boolean).pop() ?? rootPath;
}

/**
 * Why Rename folder… and Move project… can't run for this copy, or null when
 * they can. Both run in this computer's main process on a folder it has, and
 * the engine uses macOS's copy, drive and open-file tools (ditto, diskutil,
 * lsof), so a copy on another computer, or a computer that isn't a Mac, says
 * so instead of sending the call anywhere.
 */
export function projectFolderActionBlock(project: Pick<ProjectMenuProject, "binding" | "available">): string | null {
  const remote = project.binding?.kind === "remote" ? project.binding : null;
  if (remote) return `This copy is on ${remote.runtimeName || "another computer"}. Rename or move its folder from ${BRAND.NAME} there.`;
  if (!isMacPlatform()) return "Renaming or moving a project folder is only available on macOS for now.";
  if (!project.available) return "The folder isn't there right now.";
  if (!isAdeAvailable(window.ade?.projectMove)) return `Renaming or moving a folder needs the ${BRAND.NAME} desktop app.`;
  return null;
}

/**
 * The clone offer for a project with no checkout on this machine. It needs a
 * git origin to clone from.
 */
export function cloneTargetFor(args: {
  binding: OpenProjectBinding | null | undefined;
  hasLocalCheckout: boolean;
  gitOriginUrl: string | null | undefined;
}): CloneLocallyTarget | null {
  const { binding, hasLocalCheckout, gitOriginUrl } = args;
  if (hasLocalCheckout || binding?.kind !== "remote" || !gitOriginUrl) return null;
  return {
    displayName: binding.displayName,
    machineName: binding.runtimeName,
    gitOriginUrl,
    remoteKey: binding.key,
  };
}

/**
 * The rows both project menus share, grouped so each surface can put its own
 * rows around them. The hosted web client has no editors, file dialogs or
 * recents of its own, so it gets only the rows that work there.
 */
export function projectMenuSections(
  project: ProjectMenuProject,
  opts: { webMode: boolean },
  actions: {
    onChangeIcon: (target: ProjectIconDialogTarget) => void;
    onClone: (target: CloneLocallyTarget) => void;
    onTogglePin: () => void;
  },
): { open: ContextMenuEntry[]; project: ContextMenuEntry[]; copy: ContextMenuEntry[] } {
  const { webMode } = opts;
  const remote = project.binding?.kind === "remote" ? project.binding : null;
  const openIn = !webMode && project.available
    ? resolveOpenInTarget({ worktreePath: project.rootPath, binding: project.binding })
    : null;
  const open: ContextMenuEntry[] = openIn
    ? [{ kind: "open-in", key: "open-in", rootPath: openIn.rootPath, remote: openIn.remote ?? null, pin: project.binding ?? null }]
    : [];

  const projectRows: ContextMenuEntry[] = [];
  if (!webMode && project.available) {
    projectRows.push({
      kind: "item",
      key: "icon",
      label: "Change icon…",
      icon: ImageSquare,
      onSelect: () =>
        actions.onChangeIcon({
          rootPath: project.rootPath,
          displayName: project.displayName,
          hostTargetId: remote?.targetId ?? null,
          hostName: remote?.runtimeName ?? null,
          hostIconDataUrl: remote ? (project.hostIconDataUrl ?? remote.iconDataUrl ?? null) : null,
        }),
    });
  }
  if (!webMode) {
    const shownName = project.shownName || project.displayName;
    const gitOriginUrl = project.gitOriginUrl ?? project.binding?.gitOriginUrl ?? null;
    const unnamedRemote = remote && !gitOriginUrl;
    projectRows.push({
      kind: "item",
      key: "rename",
      label: "Rename…",
      icon: PencilSimple,
      disabled: Boolean(unnamedRemote),
      ...(unnamedRemote ? { title: `This project has no repository, so its name is kept on ${remote.runtimeName || "the computer that has it"}.` } : {}),
      onSelect: () => {
        void import("./ProjectNameDialog").then((m) =>
          m.openProjectNameDialog({
            currentName: shownName,
            folderName: folderNameOf(project.rootPath),
            rootPath: remote ? null : project.rootPath,
            gitOriginUrl,
          }),
        );
      },
    });
    const folderBlock = projectFolderActionBlock(project);
    const folderHint = folderBlock ? (remote ? `On ${remote.runtimeName || "another computer"}` : !isMacPlatform() ? "macOS only" : undefined) : undefined;
    const folderTarget = { projectRoot: project.rootPath, projectName: shownName };
    projectRows.push(
      {
        kind: "item",
        key: "rename-folder",
        label: "Rename folder…",
        icon: Textbox,
        disabled: folderBlock !== null,
        ...(folderBlock ? { title: folderBlock, hint: folderHint } : {}),
        onSelect: () => {
          void import("../projectMove/ProjectMoveHost").then((m) =>
            m.openMoveProjectDialog({ ...folderTarget, mode: "rename" }),
          );
        },
      },
      {
        kind: "item",
        key: "move",
        label: "Move project…",
        icon: FolderSimpleDashed,
        disabled: folderBlock !== null,
        ...(folderBlock ? { title: folderBlock, hint: folderHint } : {}),
        onSelect: () => {
          void import("../projectMove/ProjectMoveHost").then((m) =>
            m.openMoveProjectDialog({ ...folderTarget, mode: "move" }),
          );
        },
      },
    );
  }
  const cloneTarget = project.cloneTarget;
  if (!webMode && cloneTarget) {
    projectRows.push({
      kind: "item",
      key: "clone",
      label: "Add a copy on this computer…",
      icon: DownloadSimple,
      onSelect: () => actions.onClone(cloneTarget),
    });
  }
  if (!webMode && project.pinned != null) {
    projectRows.push({
      kind: "item",
      key: "pin",
      label: project.pinned ? "Unpin from recents" : "Pin to top of recents",
      icon: project.pinned ? PushPinSlash : PushPin,
      onSelect: actions.onTogglePin,
    });
  }

  const copy: ContextMenuEntry[] = [
    {
      kind: "item",
      key: "copy-path",
      label: "Copy path",
      icon: Copy,
      onSelect: () => void window.ade.app.writeClipboardText(project.rootPath).catch(() => {}),
    },
  ];
  return { open, project: projectRows, copy };
}
