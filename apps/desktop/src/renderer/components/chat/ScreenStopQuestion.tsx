import { useEffect, useRef } from "react";
import { cn } from "../ui/cn";
import { MAC_DESKTOP_SECONDARY_BUTTON } from "./MacDesktopStateCard";

/** Stop's question, asked only while something can be lost (`screenStopLoss`), and naming it. */
export function ScreenStopQuestion({ label, loss, onKeep, onStop }: {
  label: string;
  loss: string;
  onKeep: () => void;
  onStop: () => void;
}) {
  const stopRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    stopRef.current?.focus();
  }, []);
  return (
    <div
      role="alertdialog"
      aria-label={`${label}?`}
      data-testid="mac-desktop-stop-confirm"
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.stopPropagation();
        onKeep();
      }}
      className="flex min-w-0 shrink-0 flex-wrap items-center gap-2 rounded-[10px] border border-border bg-surface px-3 py-2 font-sans text-[12px] text-fg"
    >
      <span className="min-w-0 flex-1">
        <span className="font-medium">{label}?</span>
        <span className="text-muted-fg"> {loss}</span>
      </span>
      <button type="button" className={cn(MAC_DESKTOP_SECONDARY_BUTTON, "h-7")} onClick={onKeep}>
        Keep running
      </button>
      <button
        ref={stopRef}
        type="button"
        data-testid="mac-desktop-stop-confirm-yes"
        className={cn(
          MAC_DESKTOP_SECONDARY_BUTTON,
          "h-7 border-[color-mix(in_srgb,var(--color-error)_40%,transparent)] bg-[color-mix(in_srgb,var(--color-error)_18%,transparent)] hover:bg-[color-mix(in_srgb,var(--color-error)_26%,transparent)]",
        )}
        onClick={onStop}
      >
        Stop
      </button>
    </div>
  );
}
