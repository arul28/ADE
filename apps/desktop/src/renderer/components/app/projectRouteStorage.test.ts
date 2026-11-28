/* @vitest-environment jsdom */

import React from "react";
import { act, cleanup, renderHook } from "@testing-library/react";
import { MemoryRouter, useLocation, useNavigate, type Location, type NavigateFunction } from "react-router-dom";
import { afterEach, describe, expect, it } from "vitest";
import { readStoredProjectRoute, writeStoredProjectRoute } from "./projectRouteStorage";
import { useProjectRouteOwnership } from "./useProjectRouteOwnership";

const BINDING_KEY = "local:/Users/arul/ADE";
const STORAGE_KEY = `ade:project-route:${BINDING_KEY}`;

describe("project route memory", () => {
  afterEach(() => {
    cleanup();
    window.localStorage.clear();
  });

  it("never remembers a machine-scoped settings page, and restores a stale one to the default", () => {
    writeStoredProjectRoute(BINDING_KEY, "/lanes");
    writeStoredProjectRoute(BINDING_KEY, "/settings?tab=storage#diagnostics");
    // `#diagnostics` names a This computer card, so it wins over `?tab=chat`.
    writeStoredProjectRoute(BINDING_KEY, "/settings?tab=chat#diagnostics");
    writeStoredProjectRoute(BINDING_KEY, "/settings?tab=passwords");
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe("/lanes");

    // A project settings page is still remembered.
    writeStoredProjectRoute(BINDING_KEY, "/settings?tab=memory");
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe("/settings?tab=memory");

    // A value stored before machine pages were excluded restores to the default and is replaced.
    window.localStorage.setItem(STORAGE_KEY, "/settings?tab=storage#diagnostics");
    expect(readStoredProjectRoute(BINDING_KEY)).toBe("/work");
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe("/work");
  });

  // Two project tabs share one window URL (their projects may be on two
  // machines). A tab's page must never be handed the other tab's URL: not in
  // the render that switches, not while the router is still on the entry the
  // switch left, not after Back onto an entry the other project wrote.
  it("never hands one project's URL to another project's surface, through a switch and Back", () => {
    const A = "remote:mac:project-a";
    const B = "local:/repo-b";
    const shown: Array<{ active: string; route: string; live: boolean }> = [];
    const hook = renderHook(
      ({ active }: { active: string }) => {
        const location = useLocation();
        const navigate = useNavigate();
        const { routeFor } = useProjectRouteOwnership({ location, navigate, activeSurfaceKey: active, openSurfaceKeys: [A, B], restorePaused: false });
        const front = routeFor(active);
        shown.push({ active, route: front.route, live: front.routeIsLive });
        return { location, navigate, routeFor };
      },
      {
        initialProps: { active: A },
        wrapper: ({ children }: { children: React.ReactNode }) =>
          React.createElement(MemoryRouter, { initialEntries: ["/work"] }, children),
      },
    );
    const url = () => `${hook.result.current.location.pathname}${hook.result.current.location.search}`;
    const shownForB = () => shown.filter((entry) => entry.active === B).map((entry) => entry.route);

    // A's own entries (the window's first entry, keyed "default", is not one a
    // project can be told apart by, so Back stops short of it here).
    act(() => hook.result.current.navigate("/prs?pr=a-1"));
    act(() => hook.result.current.navigate("/prs?pr=a-2"));
    hook.rerender({ active: B });
    // B restores its own route; A keeps the one it left on.
    expect(url()).toBe("/work");
    expect(hook.result.current.routeFor(B)).toEqual({ route: "/work", routeIsLive: true });
    expect(hook.result.current.routeFor(A)).toEqual({ route: "/prs?pr=a-2", routeIsLive: false });

    act(() => hook.result.current.navigate("/lanes/lane-b"));
    // Back twice: past B's own entries onto one A wrote.
    act(() => hook.result.current.navigate(-1));
    act(() => hook.result.current.navigate(-1));
    expect(url()).toBe("/work");
    expect(url().startsWith("/prs?pr=a")).toBe(false);
    expect(shownForB().some((route) => route.startsWith("/prs?pr=a"))).toBe(false);
    expect(readStoredProjectRoute(B)?.startsWith("/prs?pr=a") ?? false).toBe(false);
    expect(readStoredProjectRoute(A)).toBe("/prs?pr=a-2");
  });
});

/**
 * The window's history as the browser keeps it: react-router keys the first
 * entry "default", and so does every direct `location.hash` write under the
 * hash router; the Navigation API gives each entry its own key, which a
 * replace keeps (the same slot). Stubbed at that boundary.
 */
function createWindowHistory(first: string) {
  let seq = 0;
  type Entry = { route: string; routerKey: string; navigationKey: string };
  const entries: Entry[] = [{ route: first, routerKey: "default", navigationKey: `nav-${seq++}` }];
  let index = 0;
  const listeners = new Set<() => void>();
  const locations = new Map<Entry, Location>();
  const notify = () => {
    for (const listener of [...listeners]) listener();
  };
  return {
    navigation: { get currentEntry() { return { key: entries[index]!.navigationKey }; } },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    location(): Location {
      const entry = entries[index]!;
      let location = locations.get(entry);
      if (!location) {
        const [pathname, search] = entry.route.split("?");
        location = { pathname: pathname!, search: search ? `?${search}` : "", hash: "", state: null, key: entry.routerKey };
        locations.set(entry, location);
      }
      return location;
    },
    navigate(to: string | number, options?: { replace?: boolean }) {
      if (typeof to === "number") {
        index = Math.max(0, Math.min(entries.length - 1, index + to));
      } else if (options?.replace) {
        entries[index] = { route: to, routerKey: `r-${seq++}`, navigationKey: entries[index]!.navigationKey };
      } else {
        entries.splice(index + 1);
        entries.push({ route: to, routerKey: `r-${seq++}`, navigationKey: `nav-${seq++}` });
        index += 1;
      }
      notify();
    },
    /** `window.location.hash = …`: a new entry react-router keys "default". */
    writeHash(route: string) {
      entries.splice(index + 1);
      entries.push({ route, routerKey: "default", navigationKey: `nav-${seq++}` });
      index += 1;
      notify();
    },
  };
}

describe("project route ownership on the window's own history entries", () => {
  const A = "remote:mac:project-a";
  const B = "local:/repo-b";

  afterEach(() => {
    cleanup();
    window.localStorage.clear();
    delete (window as { navigation?: unknown }).navigation;
  });

  function mount(windowHistory: ReturnType<typeof createWindowHistory>, withNavigationApi: boolean) {
    if (withNavigationApi) {
      Object.defineProperty(window, "navigation", { configurable: true, value: windowHistory.navigation });
    }
    const shown: Array<{ active: string; route: string }> = [];
    const hook = renderHook(
      ({ active }: { active: string }) => {
        const [, rerender] = React.useReducer((count: number) => count + 1, 0);
        React.useEffect(() => windowHistory.subscribe(rerender), []);
        const location = windowHistory.location();
        const { routeFor } = useProjectRouteOwnership({
          location,
          navigate: windowHistory.navigate as unknown as NavigateFunction,
          activeSurfaceKey: active,
          openSurfaceKeys: [A, B],
          restorePaused: false,
        });
        shown.push({ active, route: routeFor(active).route });
        return { location, routeFor };
      },
      { initialProps: { active: A } },
    );
    const url = () => `${hook.result.current.location.pathname}${hook.result.current.location.search}`;
    const shownFor = (key: string) => shown.filter((entry) => entry.active === key).map((entry) => entry.route);
    return { hook, url, shownFor };
  }

  it("keeps the front project on its own route on Back onto the window's first entry, which the other project wrote", () => {
    // A opens on the window's first entry, then moves on; B comes to the front.
    const windowHistory = createWindowHistory("/prs?pr=a-1");
    const { hook, url, shownFor } = mount(windowHistory, true);
    act(() => windowHistory.navigate("/work"));
    hook.rerender({ active: B });
    act(() => windowHistory.navigate(-1));
    // The entry is A's: B's page is never handed it, and B does not store it.
    expect(url()).toBe("/work");
    expect(shownFor(B).some((route) => route.startsWith("/prs?pr=a"))).toBe(false);
    expect(readStoredProjectRoute(B)?.startsWith("/prs?pr=a") ?? false).toBe(false);
    expect(readStoredProjectRoute(A)).toBe("/work");
  });

  it("gives a direct hash write the project in front when it is made, and keeps it from the other project", () => {
    const windowHistory = createWindowHistory("/work");
    const { hook, url, shownFor } = mount(windowHistory, true);
    hook.rerender({ active: B });
    act(() => windowHistory.writeHash("/settings?tab=memory"));
    // B's own navigation: neither replaced as a foreign entry nor left unstored.
    expect(url()).toBe("/settings?tab=memory");
    expect(hook.result.current.routeFor(B)).toEqual({ route: "/settings?tab=memory", routeIsLive: true });
    expect(readStoredProjectRoute(B)).toBe("/settings?tab=memory");

    // B moves on, A comes back to the front and presses Back onto B's write.
    act(() => windowHistory.navigate("/lanes/lane-b"));
    hook.rerender({ active: A });
    act(() => windowHistory.navigate(-1));
    expect(url()).not.toBe("/settings?tab=memory");
    expect(shownFor(A).includes("/settings?tab=memory")).toBe(false);
    expect(readStoredProjectRoute(A)).not.toBe("/settings?tab=memory");
  });

  it("without the Navigation API, still keeps the front project off an entry the other project wrote", () => {
    const windowHistory = createWindowHistory("/work");
    const { hook, url, shownFor } = mount(windowHistory, false);
    act(() => windowHistory.navigate("/prs?pr=a-1"));
    act(() => windowHistory.navigate("/prs?pr=a-2"));
    hook.rerender({ active: B });
    act(() => windowHistory.navigate("/lanes/lane-b"));
    act(() => windowHistory.navigate(-1));
    act(() => windowHistory.navigate(-1));
    expect(url().startsWith("/prs?pr=a")).toBe(false);
    expect(shownFor(B).some((route) => route.startsWith("/prs?pr=a"))).toBe(false);
    expect(readStoredProjectRoute(B)?.startsWith("/prs?pr=a") ?? false).toBe(false);
  });
});
