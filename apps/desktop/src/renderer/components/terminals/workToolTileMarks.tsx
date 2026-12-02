import type { CSSProperties } from "react";
import { AppWindow, ChatsCircle, Cloud, DeviceMobile, FolderOpen, Globe, Monitor, TerminalWindow } from "@phosphor-icons/react";
import { AppleDeviceIPhoneGlyph } from "../ui/appleIcons";
import { BrandMark, osBrandForPlatform } from "./workToolBrandMarks";
import type { CatalogCardId } from "./workToolCatalog";
import type { ToolMachine } from "./useToolMachines";

/**
 * A tile's mark. A tool that IS a brand shows that brand's real mark
 * (`workToolBrandMarks.tsx`: Apple, Android, Git, GitHub, Linear), Screen shows
 * the OS of the machine it runs on, and ADE's own tools (App Control,
 * Terminal, Browser, Files, Side chat) use the app's icon set, Phosphor,
 * rather than a made-up logo.
 */
export function WorkToolTileMark({
  card,
  machine,
  size,
}: {
  card: CatalogCardId;
  machine: ToolMachine | null;
  size: string;
}) {
  switch (card) {
    case "ios":
      return <BrandMark brand="apple" size={size} />;
    case "android":
      return <BrandMark brand="android" size={size} />;
    case "screen": {
      const os = osBrandForPlatform(machine?.platform);
      return os ? <BrandMark brand={os} size={size} /> : <Monitor size={size} weight="duotone" />;
    }
    case "app-control":
      return <AppWindow size={size} weight="duotone" />;
    case "terminal":
      return <TerminalWindow size={size} weight="duotone" />;
    case "browser":
      return <Globe size={size} weight="duotone" />;
    case "git":
      return <BrandMark brand="git" size={size} />;
    case "pr":
      return <BrandMark brand="github" size={size} />;
    case "issues":
      return <BrandMark brand="linear" size={size} />;
    case "files":
      return <FolderOpen size={size} weight="duotone" />;
    case "side-chat":
      return <ChatsCircle size={size} weight="duotone" />;
  }
}

/** A machine's OS mark at label size, in the text's colour. */
export function MachineOsMark({ machine, size = 11 }: { machine: Pick<ToolMachine, "platform" | "isCloudIphone">; size?: number }) {
  if (machine.isCloudIphone) return <CloudIphoneMark size={size} />;
  const os = osBrandForPlatform(machine.platform);
  return os ? <BrandMark brand={os} size={size} color="currentColor" /> : <Monitor size={size} weight="fill" />;
}

/**
 * The DAEX Cloud iPhone: the phone its sheet's title shows (`DeviceMobile`)
 * with the cloud as a badge on its corner, so it reads "a phone in the cloud",
 * not "upload". The phone is cut away around the badge (a mask, so it works on
 * any background). The phone takes the text colour; `badgeClassName` colours
 * the cloud.
 */
export function CloudIphoneMark({ size, badgeClassName }: { size: number; badgeClassName?: string }) {
  const badge = Math.round(size * 0.56);
  // The badge sits on the phone's lower-right corner, a little past its edge.
  const centre = size * 0.82;
  const cut = badge / 2 + Math.max(0.75, size / 16);
  const mask = `radial-gradient(circle at ${centre}px ${centre}px, transparent ${cut}px, #000 ${cut + 0.5}px)`;
  return (
    <span aria-hidden className="relative inline-block shrink-0" style={{ width: size, height: size }}>
      <span className="absolute inset-0" style={{ maskImage: mask, WebkitMaskImage: mask }}>
        <DeviceMobile size={size} weight="bold" style={{ display: "block" }} />
      </span>
      <Cloud
        size={badge}
        weight="fill"
        className={badgeClassName}
        style={{ position: "absolute", left: centre - badge / 2, top: centre - badge / 2, display: "block" }}
      />
    </span>
  );
}

const IPHONE_OUTLINE_STYLE: CSSProperties = { position: "absolute", inset: 0, display: "block" };

/**
 * The iOS Simulator: the device picker's iPhone outline
 * (`AppleDeviceIPhoneGlyph`) carrying the Apple mark, so it never reads as the
 * Mac desktop's plain Apple. The outline is drawn a little heavier at mark
 * size so it holds up at 13 px.
 */
export function IosSimulatorMark({ size }: { size: number }) {
  const apple = Math.max(4, Math.round(size * 0.4));
  return (
    <span aria-hidden className="relative inline-flex shrink-0 items-center justify-center [&>svg:first-child_rect:first-child]:[stroke-width:2]" style={{ width: size, height: size }}>
      <AppleDeviceIPhoneGlyph size={size} style={IPHONE_OUTLINE_STYLE} />
      <span style={{ marginTop: size * 0.12 }}>
        <BrandMark brand="apple" size={apple} />
      </span>
    </span>
  );
}
