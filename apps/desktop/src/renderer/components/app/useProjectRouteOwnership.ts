import React from "react";
import type { Location, NavigateFunction } from "react-router-dom";
import { isMachineScopedSettingsRoute } from "../settings/settingsManifest";
import { readStoredProjectRoute, writeStoredProjectRoute } from "./projectRouteStorage";
import { setBounded } from "../../../shared/boundedMap";

/** The project route of a location (`/lanes/<id>`, `/prs?pr=…`, a file, a chat), or null for a page that is not a project's. */
export function serializeProjectRoute(location: Pick<Location, "pathname" | "search" | "hash">): string | null {
  const pathname = location.pathname || "/work";
  const allowedRoots = [
    "/lanes",
    "/files",
    "/work",
    "/prs",
    "/history",
    "/automations",
    "/cto",
    "/settings",
  ];
  if (!allowedRoots.some((root) => pathname === root || pathname.startsWith(`${root}/`))) {
    return null;
  }
  return `${pathname}${location.search ?? ""}${location.hash ?? ""}`;
}

/** The route a project remembers for a location: no machine page, no one-shot external file. */
export function serializeStoredProjectRoute(location: Pick<Location, "pathname" | "search" | "hash">): string | null {
  const route = serializeProjectRoute(location);
  // A machine page is never the project's remembered route; the last project route stays.
  if (!route || isMachineScopedSettingsRoute(route)) return null;
  if (location.pathname !== "/files") return route;
  const params = new URLSearchParams(location.search ?? "");
  if (!params.has("externalPath") && !params.has("externalOpen")) return route;
  params.delete("externalPath");
  params.delete("externalOpen");
  const search = params.toString();
  return `${location.pathname}${search ? `?${search}` : ""}${location.hash ?? ""}`;
}

/** A switch that asked for `route` on `surfaceKey` while `fromKey` was the live history entry. */
type PendingRestore = { surfaceKey: string; route: string; fromKey: string };

/** Entries whose owner is remembered (Back and Forward within a session). */
const MAX_OWNED_ENTRIES = 500;

/**
 * True while the router is still on the history entry a switch left, with
 * that entry's URL: it is the previous project's. The one place this is
 * decided, for the render (`routeIsLive`) and for recording a route.
 */
function stillOnLeftEntry(pending: PendingRestore | null, activeSurfaceKey: string | null, location: Location): boolean {
  return pending != null
    && pending.surfaceKey === activeSurfaceKey
    && pending.fromKey === location.key
    && pending.route !== serializeStoredProjectRoute(location);
}

export type ProjectRouteOwnership = {
  /**
   * The route a project's surface shows, and whether it is the window's live
   * URL. A surface never gets another project's URL: not in the render that
   * switches projects, not while the router is still on the entry the switch
   * left, not on a history entry another project wrote (Back/Forward).
   */
  routeFor: (surfaceKey: string) => { route: string; routeIsLive: boolean };
};

/**
 * Which project owns the window's URL. Each project remembers its last route
 * (`projectRouteStorage`); a switch restores the incoming project's route and
 * stores the leaving one's. Each history entry is tagged with the project that
 * wrote it (by `location.key`), so Back or Forward onto another project's
 * entry is never read or stored as the front project's route.
 *
 * `restorePaused`: a machine-level page (personal chats, the browser, the
 * account) is in front; it is no project's route and must not be replaced by
 * one. `openSurfaceKeys`: the open tabs, whose remembered routes are kept.
 */
export function useProjectRouteOwnership(args: {
  location: Location;
  navigate: NavigateFunction;
  activeSurfaceKey: string | null;
  openSurfaceKeys: readonly string[];
  restorePaused: boolean;
}): ProjectRouteOwnership {
  const { location, navigate, activeSurfaceKey, openSurfaceKeys, restorePaused } = args;
  const [routesBySurfaceKey, setRoutesBySurfaceKey] = React.useState<Record<string, string>>({});
  const routesBySurfaceKeyRef = React.useRef(routesBySurfaceKey);
  routesBySurfaceKeyRef.current = routesBySurfaceKey;
  const previousActiveSurfaceKeyRef = React.useRef<string | null>(null);
  const pendingRestoreRef = React.useRef<PendingRestore | null>(null);
  const locationOwnerRef = React.useRef(new Map<string, string>());
  const locationOwner = location.key && location.key !== "default"
    ? locationOwnerRef.current.get(location.key) ?? null
    : null;

  const rememberRoute = React.useCallback((surfaceKey: string, route: string) => {
    writeStoredProjectRoute(surfaceKey, route);
    setRoutesBySurfaceKey((prev) => (prev[surfaceKey] === route ? prev : { ...prev, [surfaceKey]: route }));
  }, []);

  // A switch: store the leaving project's route, restore the incoming one's.
  React.useEffect(() => {
    if (restorePaused) return;
    const previousSurfaceKey = previousActiveSurfaceKeyRef.current;
    if (previousSurfaceKey === activeSurfaceKey) return;
    const currentRoute = serializeStoredProjectRoute(location);
    // A URL that another project's history entry holds (Back onto it) is not
    // the leaving project's route.
    const currentOwnedElsewhere = locationOwner != null && locationOwner !== previousSurfaceKey;
    if (previousSurfaceKey && currentRoute && !currentOwnedElsewhere) rememberRoute(previousSurfaceKey, currentRoute);
    previousActiveSurfaceKeyRef.current = activeSurfaceKey;
    if (!activeSurfaceKey) return;
    // The first project of the window: the URL it opened on is its route.
    if (!previousSurfaceKey && currentRoute) {
      rememberRoute(activeSurfaceKey, currentRoute);
      return;
    }
    const nextRoute = routesBySurfaceKey[activeSurfaceKey] ?? readStoredProjectRoute(activeSurfaceKey) ?? "/work";
    pendingRestoreRef.current = { surfaceKey: activeSurfaceKey, route: nextRoute, fromKey: location.key };
    if (currentRoute !== nextRoute) navigate(nextRoute, { replace: true });
  }, [activeSurfaceKey, location, locationOwner, navigate, rememberRoute, restorePaused, routesBySurfaceKey]);

  // Every move of the front project's URL: tag the entry and remember the route.
  React.useEffect(() => {
    if (!activeSurfaceKey) return;
    const route = serializeStoredProjectRoute(location);
    if (!route) return;
    if (stillOnLeftEntry(pendingRestoreRef.current, activeSurfaceKey, location)) return;
    // The restore landed, or the router moved on (a deep link, a page that
    // redirected the stored route): this URL is the project's own.
    if (pendingRestoreRef.current?.surfaceKey === activeSurfaceKey) pendingRestoreRef.current = null;
    if (locationOwner != null && locationOwner !== activeSurfaceKey) {
      // Back or Forward onto another project's entry: the entry becomes the
      // front project's own route, so the URL, the shell around the page and
      // the page all describe the page on screen. Going back does not switch
      // projects (that would open, perhaps on another machine, a tab from a
      // mouse button); a tab switch is the way to the other project.
      if (!restorePaused) {
        navigate(routesBySurfaceKeyRef.current[activeSurfaceKey] ?? readStoredProjectRoute(activeSurfaceKey) ?? "/work", { replace: true });
      }
      return;
    }
    if (location.key && location.key !== "default") {
      setBounded(locationOwnerRef.current, location.key, activeSurfaceKey, MAX_OWNED_ENTRIES);
    }
    rememberRoute(activeSurfaceKey, route);
  }, [activeSurfaceKey, location, locationOwner, navigate, rememberRoute, restorePaused]);

  // A closed tab's remembered route goes with it.
  const openKeysSignature = openSurfaceKeys.join("\n");
  React.useEffect(() => {
    const openKeys = new Set(openKeysSignature ? openKeysSignature.split("\n") : []);
    setRoutesBySurfaceKey((prev) => {
      const retained = Object.entries(prev).filter(([key]) => openKeys.has(key));
      return retained.length === Object.keys(prev).length ? prev : Object.fromEntries(retained);
    });
  }, [openKeysSignature]);

  const previousSurfaceKey = previousActiveSurfaceKeyRef.current;
  const liveLocationIsActiveSurfaces = activeSurfaceKey != null
    && (previousSurfaceKey == null || previousSurfaceKey === activeSurfaceKey)
    && (locationOwner == null || locationOwner === activeSurfaceKey)
    && !stillOnLeftEntry(pendingRestoreRef.current, activeSurfaceKey, location);

  const routeFor = React.useCallback((surfaceKey: string) => {
    const liveRoute = surfaceKey === activeSurfaceKey && liveLocationIsActiveSurfaces ? serializeProjectRoute(location) : null;
    return {
      route: liveRoute ?? routesBySurfaceKey[surfaceKey] ?? readStoredProjectRoute(surfaceKey) ?? "/work",
      routeIsLive: liveRoute != null,
    };
  }, [activeSurfaceKey, liveLocationIsActiveSurfaces, location, routesBySurfaceKey]);

  return { routeFor };
}
