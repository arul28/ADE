import { useLayoutEffect, useRef } from "react";
import { cn } from "../ui/cn";
import { WORK_TOOL_PRIMARY_BUTTON } from "../terminals/workToolChrome";
import { MacDesktopPictureCard } from "./MacDesktopPictureOverlays";
import { ScreenTakeOverLayer } from "./ScreenTakeOver";
import type { CloudMacEmbed } from "./useCloudMacEmbed";
import type { CloudMacScreen } from "./cloudMacScreen";

/** Which place gets the Mac's one frame when several ask: the biggest view of it. */
export const CLOUD_MAC_PLACE_PRIORITY = { card: 0, pane: 1, fullscreen: 2 } as const;

/** A place the Mac's one live frame (`cloudMacScreen`) can be drawn in. It fills the nearest positioned box. */
export function CloudMacScreenPlace({ screen, priority }: { screen: CloudMacScreen; priority: number }) {
  const ref = useRef<HTMLDivElement | null>(null);
  // Layout effect: it hands the frame on before React removes this element, so the page never reloads.
  useLayoutEffect(() => (ref.current ? screen.claim(ref.current, priority) : undefined), [priority, screen]);
  return <div ref={ref} className="absolute inset-0" />;
}

/**
 * A DAEX Cloud Mac's screen in the Mac Desktop pane: NoMac's own viewer
 * (`useCloudMacEmbed`), drawn in the pane or in full screen.
 *
 * Watch only (`!link.control`): Take over's layer covers the frame.
 * Controlling: no layer, the mouse and keyboard go straight to the Mac, and
 * the toolbar's Return to agent (or Esc) goes back.
 */
export function CloudMacEmbedView({
  embed,
  suffix,
  active,
}: {
  embed: CloudMacEmbed;
  /** "" in the pane, "-fs" in full screen: keeps the test ids apart. */
  suffix: "" | "-fs";
  /** This copy is the one on screen; the other draws nothing. */
  active: boolean;
}) {
  if (!active) return null;
  const { phase, link, error, switching, screen } = embed;

  if (phase === "error" || embed.gaveUp) {
    return (
      <MacDesktopPictureCard testId={`cloud-mac-embed-error${suffix}`} title="The Mac's screen didn't open" line={error ?? "The Mac is on, but its picture didn't come through."}>
        <button type="button" className={cn(WORK_TOOL_PRIMARY_BUTTON, "h-7")} onClick={embed.retry}>
          {error ? "Retry" : "Reconnect"}
        </button>
      </MacDesktopPictureCard>
    );
  }

  const opening = (
    <p
      className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center bg-surface-recessed px-4 text-center text-[12px] text-muted-fg"
      data-testid={`cloud-mac-embed-connecting${suffix}`}
    >
      Opening the Mac's screen…
    </p>
  );
  if (phase !== "ready" || !link || !screen) return opening;

  const watching = !embed.wantsControl;
  const drawing = embed.pageShown;
  return (
    <div className="absolute inset-0" data-testid={`cloud-mac-embed${suffix}`} data-control={link.control ? "user" : "watch"}>
      <CloudMacScreenPlace screen={screen} priority={suffix ? CLOUD_MAC_PLACE_PRIORITY.fullscreen : CLOUD_MAC_PLACE_PRIORITY.pane} />
      {drawing ? null : opening}
      {watching || !link.control ? (
        <ScreenTakeOverLayer testId={`cloud-mac-embed${suffix}`} busy={switching} onTakeOver={drawing ? embed.takeOver : null} />
      ) : null}
    </div>
  );
}
