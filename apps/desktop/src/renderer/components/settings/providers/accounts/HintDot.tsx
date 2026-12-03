import { useCallback, useRef, useState } from "react";
import { Question } from "@phosphor-icons/react";
import { COLORS, SANS_FONT } from "../../../lanes/laneDesignTokens";
import { AnchoredTooltip } from "../../../ui/AnchoredTooltip";

const HINT_TOOLTIP_WIDTH = 280;

/** A (?) that explains a control or a word without spending a line of the panel on it. */
export function HintDot({ label, text }: { label: string; text: string }) {
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLSpanElement | null>(null);
  // Portalled and placed against the window, so neither the panel's overflow nor
  // the window edge can cut off the sentence it exists to show.
  const show = useCallback(() => setOpen(true), []);

  return (
    <span ref={anchorRef} style={{ display: "inline-flex" }}>
      <button
        type="button"
        aria-label={`About ${label}`}
        title={text}
        onMouseEnter={show}
        onMouseLeave={() => setOpen(false)}
        onFocus={show}
        onBlur={() => setOpen(false)}
        style={{
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          width: 16,
          height: 16,
          padding: 0,
          border: "none",
          borderRadius: 999,
          background: "transparent",
          color: COLORS.textDim,
          cursor: "help",
        }}
      >
        <Question size={12} />
      </button>
      {open ? (
        <AnchoredTooltip
          open
          triggerRef={anchorRef}
          side="bottom"
          remeasureKey={text}
          onDismiss={() => setOpen(false)}
          style={{
            pointerEvents: "none",
            width: HINT_TOOLTIP_WIDTH,
            padding: "9px 11px",
            fontSize: 11,
            fontFamily: SANS_FONT,
            lineHeight: 1.5,
            color: COLORS.textSecondary,
            background: COLORS.cardBgSolid,
            border: `1px solid ${COLORS.outlineBorder}`,
            borderRadius: 8,
            boxShadow: "0 12px 32px -18px rgba(0,0,0,0.85)",
          }}
        >
          {text}
        </AnchoredTooltip>
      ) : null}
    </span>
  );
}
