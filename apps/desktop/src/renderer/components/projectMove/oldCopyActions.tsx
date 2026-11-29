import React, { useRef, useState } from "react";
import { CaretDown } from "@phosphor-icons/react";
import type { ProjectMoveOldCopyChanges, ProjectMoveOldCopyConfirmation, ProjectMoveRecord } from "../../../shared/types/projectMove";
import { AnchoredMenu } from "../ui/AnchoredMenu";
import { MENU_ITEM_CLASS, MENU_SURFACE_CLASS } from "../ui/paneMenuTokens";
import { Z_LAYERS } from "../ui/zLayers";
import { cn } from "../ui/cn";
import { confirmDialog } from "../ui/dialog";
import { showToast } from "../app/toast/toastStore";
import { announceProjectMoveChanged, displayPath, formatBytes, formatReminder, REMINDER_CHOICES } from "./projectMoveModel";
import { plainErrorText } from "../../lib/plainError";
import { relativeWhen } from "../../lib/format";
import { BRAND } from "../../../shared/brand";

export type OldCopyChoice = "delete" | "keep" | { remindInMs: number };

/** What a look at the old copy found that needs the person's say before it goes. */
function needsConfirm(changes: ProjectMoveOldCopyChanges): boolean {
  return changes.count > 0 || !changes.complete;
}

/** Whether the person already agreed to everything this look found. */
function alreadyConfirmed(changes: ProjectMoveOldCopyChanges, confirmed: ProjectMoveOldCopyConfirmation | null): boolean {
  if (!needsConfirm(changes)) return true;
  if (!confirmed) return false;
  if (!changes.complete && !confirmed.incomplete) return false;
  if (changes.count > confirmed.count) return false;
  return !changes.newest || (confirmed.newestAt !== null && changes.newest.modifiedAt <= confirmed.newestAt);
}

/**
 * Asks about files written into the old copy after the move (by programs
 * outside the app that still had the old folder open): they aren't in the
 * moved project, so they are named before they go. Null when cancelled.
 */
async function confirmChanges(changes: ProjectMoveOldCopyChanges, again: boolean): Promise<ProjectMoveOldCopyConfirmation | null> {
  const one = changes.count === 1;
  const partly = !changes.complete;
  const sure = await confirmDialog({
    title: changes.count > 0
      ? `${changes.count}${partly ? "+" : ""} file${one ? "" : "s"} changed in the old copy`
      : "Not every file in the old copy could be checked",
    message: (
      <>
        {again ? "The old copy changed again while you were deciding. " : null}
        {changes.count > 0 ? (
          <>
            {one ? "It was" : "They were"} written after the move, so {one ? "it isn't" : "they aren't"} in the moved project.
            {changes.newest ? (
              <> The newest is <code>{changes.newest.path}</code>, {relativeWhen(new Date(changes.newest.modifiedAt).toISOString())}.</>
            ) : null}
            {" "}
          </>
        ) : null}
        {partly
          ? `The old copy has too many files for ${BRAND.NAME} to check them all, so other files may have changed after the move too. `
          : null}
        Deleting the old copy deletes {changes.count > 0 && !partly ? (one ? "it" : "them") : "everything in it"} too.
      </>
    ),
    confirmLabel: changes.count > 0 ? `Delete with ${changes.count}${partly ? "+" : ""} changed file${one ? "" : "s"}` : "Delete anyway",
    destructive: true,
  });
  return sure ? { count: changes.count, newestAt: changes.newest?.modifiedAt ?? null, incomplete: partly } : null;
}

async function readChanges(moveId: string): Promise<ProjectMoveOldCopyChanges | null> {
  try {
    return (await window.ade?.projectMove?.oldCopyChanges?.(moveId)) ?? null;
  } catch {
    return null;
  }
}

/**
 * What happens to the copy a move kept: the one path every surface (the move
 * dialog, the banner, Settings) goes through, so a delete is always confirmed
 * and every choice reports the same way. Returns the updated record, or null
 * when the person cancelled or it failed.
 */
export async function chooseOldCopy(record: ProjectMoveRecord, choice: OldCopyChoice): Promise<ProjectMoveRecord | null> {
  const api = window.ade?.projectMove;
  if (!api) return null;
  let confirmedChanges: ProjectMoveOldCopyConfirmation | null = null;
  /** A look already taken after a refused delete, so it isn't taken twice. */
  let lookedAgain: ProjectMoveOldCopyChanges | null = null;
  if (choice === "delete") {
    const confirmed = await confirmDialog({
      title: `Delete the old copy of ${record.projectName}?`,
      message: (
        <>
          <code>{displayPath(record.originalParkedAt ?? "")}</code> · {formatBytes(record.originalBytes)}
        </>
      ),
      confirmLabel: "Delete",
      destructive: true,
    });
    if (!confirmed) return null;
  }
  // A delete is checked again where it runs; when the old copy changed since
  // the person was asked, they are asked again with what it holds now.
  for (let round = 0; ; round += 1) {
    if (choice === "delete") {
      const changes = lookedAgain ?? await readChanges(record.moveId);
      lookedAgain = null;
      if (changes && !alreadyConfirmed(changes, confirmedChanges)) {
        confirmedChanges = await confirmChanges(changes, round > 0);
        if (!confirmedChanges) return null;
      }
    }
    try {
      const next = await api.cleanup(
        choice === "delete" ? { moveId: record.moveId, choice: "delete", ...(confirmedChanges ? { confirmedChanges } : {}) }
          : choice === "keep" ? { moveId: record.moveId, choice: "keep" }
            : { moveId: record.moveId, choice: "remind", remindInMs: choice.remindInMs },
      );
      announceProjectMoveChanged();
      showToast({
        tone: "success",
        title: choice === "delete" ? `Deleted · ${formatBytes(record.originalBytes)} freed`
          : choice === "keep" ? "Old copy kept"
            : `${BRAND.NAME} will ask ${formatReminder(next.cleanup.remindAt)}`,
      });
      return next;
    } catch (cause) {
      if (choice === "delete" && round < 2) {
        lookedAgain = await readChanges(record.moveId);
        if (lookedAgain && !alreadyConfirmed(lookedAgain, confirmedChanges)) continue;
      }
      showToast({ tone: "error", title: "That didn't work", message: plainErrorText(cause, `${BRAND.NAME} couldn't update the old copy.`) });
      return null;
    }
  }
}

/** Delete… · Remind me ▾ · Keep, for the kept copy of a moved project. */
export function OldCopyControls({
  record,
  onChange,
}: {
  record: ProjectMoveRecord;
  onChange?: (next: ProjectMoveRecord) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const remindRef = useRef<HTMLButtonElement | null>(null);

  const choose = async (choice: OldCopyChoice) => {
    setMenuOpen(false);
    setBusy(true);
    try {
      const next = await chooseOldCopy(record, choice);
      if (next) onChange?.(next);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="ade-pm-controls">
      <button type="button" className="kit-btn kit-btn-ghost" data-size="sm" disabled={busy} onClick={() => void choose("keep")}>Keep</button>
      <button
        ref={remindRef}
        type="button"
        className="kit-btn"
        data-size="sm"
        disabled={busy}
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        onClick={() => setMenuOpen((open) => !open)}
      >
        Remind me <CaretDown size={11} />
      </button>
      <AnchoredMenu
        open={menuOpen}
        anchorRef={remindRef}
        onClose={() => setMenuOpen(false)}
        placement="bottom-end"
        zIndex={Z_LAYERS.dialogPopover}
        className={cn(MENU_SURFACE_CLASS, "w-[160px]")}
        role="menu"
      >
        {REMINDER_CHOICES.map((choice) => (
          <button
            key={choice.label}
            type="button"
            role="menuitem"
            className={cn(MENU_ITEM_CLASS, "w-full hover:bg-fg/[0.07]")}
            onClick={() => void choose({ remindInMs: choice.ms })}
          >
            {choice.label}
          </button>
        ))}
      </AnchoredMenu>
      <button type="button" className="kit-btn" data-size="sm" data-tone="crit" disabled={busy} onClick={() => void choose("delete")}>Delete…</button>
    </div>
  );
}
