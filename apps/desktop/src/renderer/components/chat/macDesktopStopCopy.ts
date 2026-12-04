import type { DesktopSeatKind, MacDesktopWindow } from "../../../shared/types/macDesktop";

/** Stopping each kind of screen, as a button names it. */
export const SCREEN_STOP_LABELS: Record<DesktopSeatKind, string> = {
  linux: "Stop Linux Desktop",
  mac: "Stop Mac Desktop",
  "windows-private": "Stop the private Windows screen",
  "windows-shared": "Stop using your main Windows desktop",
};

/**
 * What a person can lose when the screen stops, or null: Stop asks only when
 * there is something. On a Mac only the apps DAEX opened there quit; any other
 * window stays open. On a screen of its own every app quits.
 */
export function screenStopLoss(args: {
  seat: DesktopSeatKind;
  laneId: string;
  windows: readonly Pick<MacDesktopWindow, "appName" | "laneId" | "origin">[];
  /** The window list can be out of date. */
  uncertain: boolean;
}): string | null {
  const ownScreen = args.seat === "linux" || args.seat === "windows-private";
  const apps = [...new Set(args.windows
    .filter((entry) => entry.laneId === args.laneId && (ownScreen || entry.origin === "ade_launched"))
    .map((entry) => entry.appName))];
  if (apps.length === 0) return args.uncertain ? "Apps open on it quit, even with unsaved work." : null;
  if (apps.length === 1) return `${apps[0]} quits, even with unsaved work.`;
  const named = apps.length > 3 ? [...apps.slice(0, 2), `${apps.length - 2} more apps`] : apps;
  return `${named.slice(0, -1).join(", ")} and ${named.at(-1)} quit, even with unsaved work.`;
}
