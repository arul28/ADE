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
import type { OpenProjectBinding } from "./types/core";
import { desktopProductName, desktopSeatKind } from "./desktopSeat";
import { remoteProjectBindingKey } from "./projectIdentity";

/**
 * The bots scope runtime's own project id (its database rows and runtime
 * identity), what `projects.add` answers for its folder, and the project a
 * scout's screen pin names. Never a real project's id (those are
 * `project_…`). Where a chat's scope is named, the bots scope is
 * `{ kind: "bots" }`, never this id.
 */
export const BOTS_SCOPE_PROJECT_ID = "daex-bots-scope";

/**
 * The root path that names This computer's bots scope in a local pin. Never a
 * real folder: main sends it to this computer's brain as
 * `BOTS_SCOPE_PROJECT_ID`, the way `MACHINE_SCOPE_ROOT_PATH` works.
 */
export const BOTS_SCOPE_ROOT_PATH = "daex:bots-scope";

export function isBotsScopeRootPath(rootPath: string | null | undefined): boolean {
  return typeof rootPath === "string" && rootPath.trim() === BOTS_SCOPE_ROOT_PATH;
}

const screenPins = new Map<string, OpenProjectBinding>();

/**
 * The pin a scout's own screen is watched through: its home's bots scope.
 * Every pin-aware `window.ade.macDesktop` call (and its event feed) takes it,
 * so start, stream and stop all reach that one machine:
 * - This computer: a local pin whose root is `BOTS_SCOPE_ROOT_PATH`.
 * - Another computer or a DAEX Cloud computer: its saved connection's target
 *   id and `BOTS_SCOPE_PROJECT_ID`.
 * The same home gives the same object, so an effect keyed on the pin does
 * not restart on every list tick. A CTO's lane screen is not this: it uses
 * its project copy's pin.
 */
export function botScreenPin(
  home:
    | { kind: "this"; name: string }
    | { kind: "remote"; targetId: string; name: string; hostname?: string | null },
): OpenProjectBinding {
  const cacheKey = home.kind === "this"
    ? `this|${home.name}`
    : `remote|${home.targetId}|${home.name}|${home.hostname ?? ""}`;
  const cached = screenPins.get(cacheKey);
  if (cached) return cached;
  const pin: OpenProjectBinding = home.kind === "this"
    ? { kind: "local", key: `local:${BOTS_SCOPE_ROOT_PATH}`, rootPath: BOTS_SCOPE_ROOT_PATH, displayName: home.name }
    : {
        kind: "remote",
        key: remoteProjectBindingKey(home.targetId, BOTS_SCOPE_PROJECT_ID),
        targetId: home.targetId,
        runtimeName: home.name,
        transport: "paired",
        ...(home.hostname ? { hostname: home.hostname } : {}),
        projectId: BOTS_SCOPE_PROJECT_ID,
        rootPath: "",
        displayName: home.name,
      };
  screenPins.set(cacheKey, pin);
  return pin;
}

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
