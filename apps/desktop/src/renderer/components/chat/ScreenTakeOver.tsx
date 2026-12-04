import { Cursor } from "@phosphor-icons/react";
import { cn } from "../ui/cn";
import { WORK_TOOL_CHROME_CHIP, WorkToolChromeButton } from "../terminals/workToolChrome";

/**
 * Take over and its way back, the same for every computer screen: a button
 * centred on the picture while the person only watches, and one slot in the
 * toolbar that reads "Take over", then "Return to agent".
 */

/** Covers a watched picture, so a stray click never reaches the computer. Hover (or Tab) shows the button. */
export function ScreenTakeOverLayer({ busy, onTakeOver, testId }: {
  busy: boolean;
  /** Null while there is nothing to take over: the layer only covers. */
  onTakeOver: (() => void) | null;
  testId: string;
}) {
  return (
    <div data-testid={`${testId}-watch`} className="group/takeover absolute inset-0 z-[10] flex items-center justify-center">
      {onTakeOver ? (
        <button
          type="button"
          data-testid={`${testId}-takeover`}
          onClick={onTakeOver}
          disabled={busy}
          className={cn(
            // Solid: it sits on any picture, a white window included.
            "inline-flex h-8 items-center gap-1.5 rounded-[8px] border border-white/15 bg-black/80 px-3 font-sans text-[12px] font-medium text-white shadow-float transition-opacity duration-150 ease-out hover:bg-black focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70",
            // Never an unseen target: a touch screen has no hover, so it always shows the button.
            busy ? null : "pointer-events-none opacity-0 group-hover/takeover:pointer-events-auto group-hover/takeover:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100",
          )}
        >
          <Cursor size={14} />
          {busy ? "Taking over…" : "Take over"}
        </button>
      ) : null}
    </div>
  );
}

/** The toolbar's slot: Take over while watching, Return to agent while driving. */
export function ScreenControlButton({ driving, busy, blockedReason = null, onTakeOver, onReturn, suffix }: {
  driving: boolean;
  busy: boolean;
  /** Why the person can't take over now. */
  blockedReason?: string | null;
  onTakeOver: () => void;
  onReturn: () => void;
  /** "" in the pane, "-fs" in full screen: keeps the test ids apart. */
  suffix: "" | "-fs";
}) {
  if (driving) {
    return (
      <button
        type="button"
        data-testid={`screen-return-control${suffix}`}
        onClick={onReturn}
        aria-label="Return to agent"
        title="Return to agent (Esc)"
        className={cn(WORK_TOOL_CHROME_CHIP, "shrink-0 gap-1.5 whitespace-nowrap bg-amber-400/15 px-2 text-amber-200 hover:bg-amber-400/25")}
      >
        {/* A narrow pane keeps its other buttons: the key goes first, then the words after "Return". */}
        <span>Return<span className={suffix ? undefined : "hidden @[310px]:inline"}> to agent</span></span>
        <kbd className={cn("text-[10px] text-amber-200/70", suffix ? null : "hidden @[350px]:inline")}>Esc</kbd>
      </button>
    );
  }
  return (
    <WorkToolChromeButton
      label={blockedReason ?? (busy ? "Taking over…" : "Take over")}
      onClick={onTakeOver}
      disabled={busy || blockedReason != null}
      testId={`mac-desktop-takeover${suffix}`}
    >
      <Cursor size={16} />
    </WorkToolChromeButton>
  );
}
