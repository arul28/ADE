import { GearSix } from "@phosphor-icons/react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import type { ReactNode } from "react";

import type { OpenProjectBinding } from "../../../shared/types/core";
import type { DeeplinkSettingsTarget } from "../../../shared/deeplinks";
import { navigateToAppTarget } from "../../lib/openExternal";
import { chatSettingsMachineId } from "../chat/chatDeeplinks";
import {
  isComputerSettingsEntry,
  settingsEntryById,
  settingUnavailableReason,
  type SettingEntry,
} from "../settings/settingsManifest";
import { cn } from "./cn";
import { MENU_ITEM_CLASS, MENU_SEPARATOR_CLASS } from "./paneMenuTokens";

export type SettingsLinkScope = {
  /** The runtime the menu acts on. A Computer page opens that machine's copy. */
  pin?: OpenProjectBinding | null;
  /** Use when the caller already knows the machine id; wins over `pin`. */
  machineId?: string | null;
};

/**
 * Where a settings link goes, or null when this window cannot show the card
 * (web-hidden on DAEX Web, Mac-only on Windows, a project setting in
 * standalone Settings). Resolves the machine as a settings chip in a chat
 * does (`openSettingFromChat`): a Computer page opens on the scope's machine,
 * or the tab's bound machine when there is no scope; other pages name none.
 */
export function settingsLinkTarget(
  entryId: string,
  scope: SettingsLinkScope = {},
): { entry: SettingEntry; target: DeeplinkSettingsTarget } | null {
  const entry = settingsEntryById(entryId);
  if (!entry || settingUnavailableReason(entry)) return null;
  const machineId = isComputerSettingsEntry(entry)
    ? scope.machineId ?? chatSettingsMachineId({ pin: scope.pin ?? null })
    : null;
  return { entry, target: { kind: "settings", entryId: entry.id, ...(machineId ? { machineId } : {}) } };
}

/** Open a settings card from a menu or context menu. False when it is out of reach here. */
export function openSettingsLink(entryId: string, scope: SettingsLinkScope = {}): boolean {
  const link = settingsLinkTarget(entryId, scope);
  if (!link) return false;
  navigateToAppTarget(link.target);
  return true;
}

export type MenuSettingsFooterProps = SettingsLinkScope & {
  /** Manifest id from `shared/settingsManifest.ts`. */
  entryId: string;
  /** Short label; defaults to the entry's label plus "…". */
  label?: string;
  /** Close the enclosing popover or menu. Runs before the navigation. */
  onBeforeNavigate?: () => void;
  /**
   * - `menu`: a hairline, then a quiet full-width row, for a hand-built popover.
   * - `dropdown`: the same look as a Radix `DropdownMenu.Item`, inside a
   *   `DropdownMenu.Content`, so arrow keys reach it and a pick closes the menu.
   * - `inline`: a quiet link in a line of text (a dialog), with no hairline.
   */
  variant?: "menu" | "dropdown" | "inline";
  className?: string;
  /**
   * What shows when this window cannot open the card. Null by default, so a
   * menu row disappears; an inline link in a sentence passes its plain text.
   */
  fallback?: ReactNode;
};

const ROW_CLASS = "w-full gap-2 text-left text-[11px] text-muted-fg/65 hover:text-fg data-[highlighted]:text-fg";

/**
 * The quiet "Settings…" row at the foot of a menu: it opens the one settings
 * card that controls what the menu shows. Renders nothing (or `fallback`)
 * when this window cannot show that card, so it is never a dead link.
 */
export function MenuSettingsFooter({
  entryId,
  label,
  pin,
  machineId,
  onBeforeNavigate,
  variant = "menu",
  className,
  fallback = null,
}: MenuSettingsFooterProps) {
  const entry = settingsEntryById(entryId);
  if (!entry || settingUnavailableReason(entry)) return <>{fallback}</>;
  const text = label ?? `${entry.label}…`;
  const open = () => {
    onBeforeNavigate?.();
    openSettingsLink(entryId, { pin, machineId });
  };

  if (variant === "inline") {
    return (
      <button
        type="button"
        onClick={open}
        className={cn(
          "inline cursor-pointer rounded-sm p-0 align-baseline font-medium text-fg/75 underline decoration-fg/25 underline-offset-2",
          "transition-colors hover:text-fg hover:decoration-fg/60 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-fg/30",
          className,
        )}
      >
        {text}
      </button>
    );
  }

  const icon = <GearSix size={12} className="shrink-0" aria-hidden />;
  if (variant === "dropdown") {
    return (
      <>
        <DropdownMenu.Separator className={MENU_SEPARATOR_CLASS} />
        <DropdownMenu.Item className={cn(MENU_ITEM_CLASS, ROW_CLASS, className)} onSelect={open}>
          {icon}
          <span className="min-w-0 truncate">{text}</span>
        </DropdownMenu.Item>
      </>
    );
  }

  return (
    <>
      <div role="separator" className={MENU_SEPARATOR_CLASS} />
      <button
        type="button"
        onClick={open}
        className={cn(MENU_ITEM_CLASS, ROW_CLASS, "hover:bg-fg/[0.07] focus-visible:bg-fg/[0.07]", className)}
      >
        {icon}
        <span className="min-w-0 truncate">{text}</span>
      </button>
    </>
  );
}
