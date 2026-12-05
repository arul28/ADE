import type { ReactNode } from "react";
import { GearSix, SidebarSimple } from "@phosphor-icons/react";

/**
 * The CTO page's header: its status word, the start switch (which names the
 * CTO) where the new-chat page has it, and the panel and settings buttons.
 */
export function CtoHeader({
  name,
  statusPhrase,
  panelOpen,
  settingsOpen,
  controlsDisabled,
  onTogglePanel,
  onOpenSettings,
  children,
}: {
  name: string;
  statusPhrase: string | null;
  panelOpen: boolean;
  settingsOpen: boolean;
  controlsDisabled: boolean;
  onTogglePanel: () => void;
  onOpenSettings: () => void;
  children: ReactNode;
}) {
  return (
    <div className="ade-cto-header ade-cto-header-switch" data-testid="cto-header">
      <span className="ade-cto-pill-status" aria-live="polite" title={statusPhrase ? `${name}, ${statusPhrase.toLowerCase()}` : undefined}>
        {statusPhrase}
      </span>
      {children}
      <div className="ade-cto-header-actions">
        <button
          type="button"
          className="kit-icon-btn ade-cto-header-btn"
          aria-pressed={panelOpen}
          aria-label={panelOpen ? "Hide panel" : "Show panel"}
          title={panelOpen ? "Hide panel" : "Show panel"}
          disabled={controlsDisabled}
          onClick={onTogglePanel}
        >
          <SidebarSimple size={14} weight={panelOpen ? "fill" : "regular"} style={{ transform: "scaleX(-1)" }} />
        </button>
        <button
          type="button"
          className="kit-icon-btn ade-cto-header-btn"
          aria-pressed={settingsOpen}
          aria-label={`${name} settings`}
          title={settingsOpen ? "Back to chat" : "Settings"}
          disabled={controlsDisabled}
          onClick={onOpenSettings}
        >
          <GearSix size={14} weight={settingsOpen ? "fill" : "regular"} />
        </button>
      </div>
    </div>
  );
}
