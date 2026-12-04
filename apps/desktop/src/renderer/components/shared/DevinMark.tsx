import React from "react";
import { cn } from "../ui/cn";
import devinGlyphSrc from "../../assets/provider-logos/devin-glyph.svg";

/**
 * Monochrome Devin glyph for the top bar and cloud-agents panel.
 *
 * Kept in its own small module (and re-exported from `ProviderLogos.tsx`) so
 * `TopBar` / `cloudAgentsModel` do not pull the full `@lobehub/icons` provider
 * logo barrel (~255 KB) into the initial App bundle.
 */
export function DevinMark({ size = 15, className }: { size?: number; className?: string }) {
  const mask = `url("${devinGlyphSrc}")`;
  return (
    <span
      aria-hidden
      data-devin-mark
      className={cn("inline-block shrink-0", className)}
      style={{
        width: size,
        height: size,
        backgroundColor: "currentColor",
        WebkitMaskImage: mask,
        WebkitMaskSize: "contain",
        WebkitMaskRepeat: "no-repeat",
        WebkitMaskPosition: "center",
        maskImage: mask,
        maskSize: "contain",
        maskRepeat: "no-repeat",
        maskPosition: "center",
      }}
    />
  );
}
