import { useRef } from "react";
import { Cursor, Eye } from "@phosphor-icons/react";
import { cn } from "../ui/cn";
import { WORK_TOOL_CHROME_CHIP, WORK_TOOL_PRIMARY_BUTTON, WorkToolChromeButton } from "../terminals/workToolChrome";
import { MacDesktopPictureCard } from "./MacDesktopPictureOverlays";
import type { CloudMacEmbed } from "./useCloudMacEmbed";
import { BRAND } from "../../../shared/brand";
import { isNoMacViewUrl } from "../../../shared/cloudMac";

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

/**
 * A DAEX Cloud Mac's screen in the Mac Desktop pane: NoMac's own viewer in a
 * frame (`useCloudMacEmbed`), drawn in the pane and again in full screen.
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
  /** This copy is the one on screen; the other draws nothing, so only one frame streams. */
  active: boolean;
}) {
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  if (!active) return null;
  const { phase, link, error, switching } = embed;

  if (phase === "error") {
    return (
      <MacDesktopPictureCard testId={`cloud-mac-embed-error${suffix}`} title="The Mac's screen didn't open" line={error ?? "Try again in a moment."}>
        <button type="button" className={cn(WORK_TOOL_PRIMARY_BUTTON, "h-7")} onClick={embed.retry}>
          Retry
        </button>
      </MacDesktopPictureCard>
    );
  }

  // Checked again where it is framed: only NoMac's viewer page goes in.
  if (phase !== "ready" || !link || !isNoMacViewUrl(link.url)) {
    return (
      <p
        className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center px-4 text-center text-[12px] text-muted-fg"
        data-testid={`cloud-mac-embed-connecting${suffix}`}
      >
        Opening the Mac's screen…
      </p>
    );
  }

  const watching = !link.control;
  return (
    <div className="group absolute inset-0" data-testid={`cloud-mac-embed${suffix}`} data-control={link.control ? "user" : "watch"}>
      <iframe
        ref={frameRef}
        key={link.url}
        src={link.url}
        title={`${BRAND.CLOUD_NAME} Mac screen`}
        allow="clipboard-read; clipboard-write; fullscreen; keyboard-map"
        referrerPolicy="no-referrer"
        className="block h-full w-full border-0 bg-black"
        // Controlling: the keyboard goes to the Mac as soon as its page is in.
        onLoad={() => {
          if (link.control) frameRef.current?.focus();
        }}
        tabIndex={watching ? -1 : 0}
      />
      {watching ? (
        <div
          data-testid={`cloud-mac-embed-watch${suffix}`}
          // The layer only covers the frame: it handles no pointer event itself, so a
          // click on it does nothing and Take over gets its own.
          className="absolute inset-0 z-[11] flex items-center justify-center bg-transparent"
        >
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
        </div>
      ) : null}
    </div>
  );
}
