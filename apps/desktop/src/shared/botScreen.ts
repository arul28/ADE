/**
 * DAEX Scouts: a scout's own screen, as `bots.call` `computerView` names it.
 *
 * A scout that is not a project's CTO owns a screen of its own on its home
 * (`daex screen` in its chat), keyed by its id where a lane's screen is keyed
 * by the lane's id: one display, one browser profile and one stream per scout.
 * A project's CTO acts on its project lane's screen, as before. The Computer
 * tab reads this to show what is open and starts nothing: the live picture is
 * the existing `mac_desktop` stream of `ownerId`, addressed to the home's
 * `projectId` (the bots scope's id for a scout, the project's for a CTO).
 */
import type { DesktopSeatKind, MacDesktopStatus } from "./types/macDesktop";
import { desktopProductName, desktopSeatKind } from "./desktopSeat";

export type BotComputerScreenWindow = {
  id: number;
  title: string | null;
  appName: string;
  minimized: boolean;
};

export type BotComputerScreen = {
  /** The `laneId` every `mac_desktop` action takes for this screen. */
  ownerId: string;
  /** `bot`: the scout's own screen (bots scope). `lane`: a CTO's project lane screen. */
  ownerKind: "bot" | "lane";
  /** The runtime on the home that holds the screen (pin it with the home's machine). */
  projectId: string;
  /** "Linux Desktop", "Mac Desktop" or "Windows Desktop". */
  product: string;
  seat: DesktopSeatKind;
  width: number;
  height: number;
  windows: BotComputerScreenWindow[];
  /** A live view is running (someone is watching). */
  streaming: boolean;
  recording: boolean;
};

/** The screen from the seat service's status of its owner; null when it has no display. */
export function botComputerScreenOf(
  status: Pick<MacDesktopStatus, "platform" | "display" | "windows" | "stream" | "recording" | "windowsDesktop"> | null,
  owner: { ownerId: string; ownerKind: "bot" | "lane"; projectId: string },
): BotComputerScreen | null {
  const display = status?.display ?? null;
  if (!status || !display || display.laneId !== owner.ownerId) return null;
  return {
    ...owner,
    product: desktopProductName(status.platform),
    seat: desktopSeatKind({ platform: status.platform, display, windowsDesktop: status.windowsDesktop ?? null }),
    width: display.width,
    height: display.height,
    windows: status.windows
      // The status read is already scoped to the owner; a window another owner holds never shows.
      .filter((window) => window.laneId == null || window.laneId === owner.ownerId)
      .map((window) => ({ id: window.id, title: window.title, appName: window.appName, minimized: window.minimized })),
    streaming: status.stream?.running === true,
    recording: status.recording?.running === true,
  };
}
