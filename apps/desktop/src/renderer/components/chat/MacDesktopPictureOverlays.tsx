import type { ReactNode } from "react";
import { cn } from "../ui/cn";
import { WORK_TOOL_PRIMARY_BUTTON } from "../terminals/workToolChrome";

/**
 * A small card centred on the picture. Only its own box takes the pointer:
 * the rest of the screen stays the surface's, so a takeover is not blocked.
 */
export function MacDesktopPictureCard({
  testId,
  title,
  line,
  children,
}: {
  testId: string;
  title: string;
  line: string;
  children?: ReactNode;
}) {
  return (
    <div className="pointer-events-none absolute inset-0 z-[12] flex items-center justify-center p-3">
      <div
        role="status"
        data-testid={testId}
        className="pointer-events-auto flex max-w-[320px] flex-col items-center gap-2 rounded-[12px] border border-border/70 bg-[color-mix(in_srgb,var(--color-surface)_92%,transparent)] px-4 py-3 text-center font-sans shadow-float"
      >
        <p className="text-[13px] font-medium text-fg">{title}</p>
        <p className="text-[12px] leading-5 text-muted-fg">{line}</p>
        {children}
      </div>
    </div>
  );
}

/**
 * A live Linux screen with nothing open is one flat colour, which reads as
 * dead: this card says so and opens the app picker. The pane decides when it
 * shows (see `MacDesktopPaneView`).
 */
export function MacDesktopEmptyScreenHint({ onAddApp }: { onAddApp: () => void }) {
  return (
    <MacDesktopPictureCard testId="mac-desktop-empty-screen" title="Nothing is open yet" line="Open an app, or ask the agent to.">
      <button type="button" className={cn(WORK_TOOL_PRIMARY_BUTTON, "h-7")} onClick={onAddApp}>
        Add app
      </button>
    </MacDesktopPictureCard>
  );
}
