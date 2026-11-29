import React, { useRef, useState, useSyncExternalStore } from "react";
import { Dialog as AppDialog } from "../ui/dialog/Dialog";
import { Banner } from "../ui/notice/Banner";
import { showToast } from "../app/toast/toastStore";
import { announceProjectDisplayNameChanged } from "../../lib/useProjectRecords";
import { plainErrorText } from "../../lib/plainError";
import { BRAND } from "../../../shared/brand";

/**
 * Rename… on a project: the name the tabs, Home, the window title and the
 * project menus show. The folder keeps its name (Rename folder… changes it).
 *
 * With a repository the name is the account's: every computer of the account
 * shows it, and a copy on another computer is named from here (the account
 * call takes no pin). Without one it is this computer's, for a folder here.
 */
export type ProjectNameDialogTarget = {
  /** The name shown now. */
  currentName: string;
  /** The folder's own name: what an empty name shows. */
  folderName: string;
  /** The folder, when the copy is on this computer; null for a copy on another one. */
  rootPath: string | null;
  /** The copy's origin; null for a folder with no repository. */
  gitOriginUrl: string | null;
};

let dialogTarget: ProjectNameDialogTarget | null = null;
const listeners = new Set<() => void>();

export function openProjectNameDialog(target: ProjectNameDialogTarget): void {
  dialogTarget = target;
  for (const listener of listeners) listener();
}

function closeProjectNameDialog(): void {
  dialogTarget = null;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Mounted once at the app shell, so the tab menu and Home can both open it. */
export function ProjectNameDialogHost() {
  const target = useSyncExternalStore(subscribe, () => dialogTarget, () => null);
  return <ProjectNameDialog target={target} onClose={closeProjectNameDialog} />;
}

export function ProjectNameDialog({ target, onClose }: { target: ProjectNameDialogTarget | null; onClose: () => void }) {
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [openedFor, setOpenedFor] = useState<ProjectNameDialogTarget | null>(null);

  // Reset while rendering (not in an effect), so the field already holds the
  // name when the dialog focuses it and selects it.
  if (target !== openedFor) {
    setOpenedFor(target);
    if (target) {
      // The folder's name is what an empty field means: start empty then.
      setName(target.currentName === target.folderName ? "" : target.currentName);
      setError(null);
      setSaving(false);
    }
  }

  const shared = Boolean(target?.gitOriginUrl);
  const unchanged = target ? (name.trim() || target.folderName) === target.currentName : true;

  const save = async () => {
    if (!target || saving || unchanged) return;
    setSaving(true);
    setError(null);
    try {
      const result = await window.ade.project.setDisplayName({
        name,
        rootPath: target.rootPath,
        gitOriginUrl: target.gitOriginUrl,
      });
      announceProjectDisplayNameChanged();
      if (result.accountProblem) {
        showToast({
          tone: "warning",
          title: "Saved on this computer only",
          message: `${result.accountProblem} Your other computers keep the name they show.`,
        });
      }
      onClose();
    } catch (cause) {
      setError(plainErrorText(cause, `${BRAND.NAME} couldn't rename the project.`));
      setSaving(false);
    }
  };

  return (
    <AppDialog
      open={target != null}
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
      title="Rename project"
      description={shared
        ? "Every computer on your account shows this name. The folder keeps its name."
        : "Shown on this computer. The folder keeps its name."}
      size="sm"
      width={380}
      stopClickPropagation
      initialFocusRef={inputRef}
      testId="project-name-dialog"
      actions={[
        { label: "Cancel", variant: "secondary", disabled: saving, onClick: onClose },
        { label: "Save", variant: "solid", busy: saving, disabled: saving || unchanged, onClick: () => void save() },
      ]}
    >
      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        <input
          ref={inputRef}
          className="ade-dialog-input"
          aria-label="Project name"
          value={name}
          placeholder={target?.folderName ?? ""}
          maxLength={256}
          spellCheck={false}
          onChange={(event) => setName(event.target.value)}
          // Typing replaces the name, as in Finder.
          onFocus={(event) => event.currentTarget.select()}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              void save();
            }
          }}
        />
        <span style={{ fontSize: 11.5, color: "var(--color-muted-fg)" }}>
          {target ? `Leave it empty to show the folder's name, ${target.folderName}.` : null}
        </span>
        {error ? <Banner layout="inline" model={{ id: "project-name-error", tone: "error", title: error }} /> : null}
      </div>
    </AppDialog>
  );
}
