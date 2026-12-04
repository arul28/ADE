import { lazy, Suspense } from "react";
import { useNotchWatching } from "./notchWatch";

const NotchDeskFeed = lazy(() => import("./NotchDeskFeed").then((m) => ({ default: m.NotchDeskFeed })));

/** Nothing until main asks this window to watch Focus for the notch. */
export function NotchDesk() {
  return useNotchWatching() ? <Suspense fallback={null}><NotchDeskFeed /></Suspense> : null;
}
