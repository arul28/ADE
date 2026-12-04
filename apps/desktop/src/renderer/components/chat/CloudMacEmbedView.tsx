import { useLayoutEffect, useRef } from "react";
import { Cursor, Eye } from "@phosphor-icons/react";
import { cn } from "../ui/cn";
import { WORK_TOOL_CHROME_CHIP, WORK_TOOL_PRIMARY_BUTTON, WorkToolChromeButton } from "../terminals/workToolChrome";
import { MacDesktopPictureCard } from "./MacDesktopPictureOverlays";
import type { CloudMacEmbed } from "./useCloudMacEmbed";
import type { CloudMacScreen } from "./cloudMacScreen";

/**
 * Take over and its way back, in the pane's chrome row: Take over asks for a
 * controlling link, and Watch only, spelled out, gives it up.
 */
export function CloudMacEmbedChromeControls({ embed, suffix }: { embed: CloudMacEmbed; suffix: "" | "-fs" }) {
  if (embed.phase !== "ready") return null;
  if (embed.link?.control) {
    return (
      <button
        type="button"
        data-testid={`cloud-mac-embed-watch-only${suffix}`}
        onClick={embed.watchOnly}
        disabled={embed.switching}
        title="Stop controlling the Mac and only watch"
        className={cn(WORK_TOOL_CHROME_CHIP, "shrink-0 gap-1.5 whitespace-nowrap px-2 text-fg/90 hover:bg-fg/[0.08]")}
      >
        <Eye size={14} />
        {embed.switching ? "Switching…" : "Watch only"}
      </button>
    );
  }
  return (
    <WorkToolChromeButton
      label={embed.switching ? "Taking over…" : "Take over"}
      onClick={embed.takeOver}
      disabled={embed.switching}
      testId={`mac-desktop-takeover${suffix}`}
    >
      <Cursor size={16} />
    </WorkToolChromeButton>
  );
}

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
 * Watch only (`!link.control`): a clear layer covers the frame, so a stray
 * click never reaches the Mac, and hovering it (or tabbing to it) brings up
 * Take over. Controlling: no layer, the mouse and keyboard go straight to the
 * Mac, and the chrome row's Watch only goes back.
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
  const drawing = embed.pictureStatus === "playing";
  return (
    <div className="group absolute inset-0" data-testid={`cloud-mac-embed${suffix}`} data-control={link.control ? "user" : "watch"}>
      <CloudMacScreenPlace screen={screen} priority={suffix ? CLOUD_MAC_PLACE_PRIORITY.fullscreen : CLOUD_MAC_PLACE_PRIORITY.pane} />
      {drawing ? null : opening}
      {watching || !link.control ? (
        <div
          data-testid={`cloud-mac-embed-watch${suffix}`}
          // The layer only covers the frame: it handles no pointer event itself, so a
          // click on it does nothing and Take over gets its own.
          className="absolute inset-0 z-[11] flex items-center justify-center bg-transparent"
        >
          {drawing ? (
            <button
              type="button"
              data-testid={`cloud-mac-embed-takeover${suffix}`}
              onClick={embed.takeOver}
              disabled={switching}
              className={cn(
                WORK_TOOL_PRIMARY_BUTTON,
                "h-8 gap-1.5 px-3 opacity-0 shadow-float transition-opacity duration-150 ease-out",
                "group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100",
                switching ? "opacity-100" : null,
              )}
            >
              <Cursor size={14} />
              {switching ? "Taking over…" : "Take over"}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
