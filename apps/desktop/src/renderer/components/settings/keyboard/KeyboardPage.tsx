import { useMemo, type CSSProperties } from "react";
import type { KeybindingsSnapshot } from "../../../../shared/types";
import { readKeybindingsSnapshot } from "../../../lib/keybindingStore";
import { isWebClientMode } from "../../../lib/webClientMode";
import { useAppStore } from "../../../state/appStore";
import { useQuickSlotsStore } from "../../../quickSlots/quickSlotsStore";
import { SettingsColumn } from "../primitives";
import { CaptureGestureSection } from "../CaptureGestureSection";
import { currentKeyboardPlatform, useShortcutNotes } from "./keyboardParts";
import { QuickSlotsCards } from "./QuickSlotsCards";
import { ShortcutsCard } from "./ShortcutsCard";
import { QuickPromptSection } from "./QuickPromptSection";
import "../integrations/integrationPage.css";
import "./keyboardPage.css";

/** The cards are shared with the integration pages, which tint them; here they are plain. */
const PAGE_VARS = {
  "--ig-accent": "var(--color-fg)",
  "--provider-accent": "var(--color-fg)",
  "--provider-brand": "var(--color-fg)",
} as CSSProperties;

/**
 * Settings › Keyboard: the shortcuts, then Quick slots and the model profiles
 * they can run. One page, because a chord can only mean one thing: the shortcut
 * list flags a chord a Quick slot would take first, and the Quick slots card
 * names the shortcuts its leader hides.
 */
export function KeyboardPage() {
  const platform = useMemo(currentKeyboardPlatform, []);
  const web = isWebClientMode();
  const snapshot: KeybindingsSnapshot = useAppStore((state) => state.keybindings) ?? readKeybindingsSnapshot();
  const leader = useQuickSlotsStore((state) => state.leader);
  const notes = useShortcutNotes(snapshot, leader, platform, web);

  return (
    <SettingsColumn wide>
      <div
        id="keyboard"
        data-settings-anchor="keyboard"
        className="ade-pv-provider ade-ig-page ade-kbp-page"
        style={PAGE_VARS}
      >
        <QuickPromptSection snapshot={snapshot} platform={platform} web={web} leader={leader} />
        <ShortcutsCard snapshot={snapshot} notes={notes} platform={platform} web={web} leader={leader} />
        <QuickSlotsCards snapshot={snapshot} platform={platform} />
        {web ? null : <CaptureGestureSection />}
      </div>
    </SettingsColumn>
  );
}
