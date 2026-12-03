import React, { startTransition, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { GearSix } from "@phosphor-icons/react";
import { cn } from "../../ui/cn";
import { selectActiveProjectStateKey, useAppStore } from "../../../state/appStore";
import { isWebClientMode, WEB_CLIENT_TAB_PATHS } from "../../../lib/webClientMode";
import { pressActivation } from "../../../lib/pressActivation";
import { preloadRoute } from "../../../lib/routePreload";
import { readStoredProjectSettingsRoute } from "../projectRouteStorage";
import { HelpMenu } from "../../onboarding/HelpMenu";
import {
  commitProjectSidebarWidth,
  getProjectSidebarPrefs,
  setProjectSidebarDrawerOpen,
  setProjectSidebarWidth,
  useProjectSidebarPrefs,
} from "./projectSidebarPrefs";
import { useProjectSidebarSlotTarget } from "./ProjectSidebarSlot";
import { StarRepoPill } from "./StarRepoPill";
import { InviteFriendsPill } from "./InviteFriendsPill";
import { lastSettingsRoute, rememberProjectRoute, settingsReturnRoute } from "./settingsReturnRoute";
import {
  PROJECT_SIDEBAR_FOOTER_TABS,
  PROJECT_SIDEBAR_TABS,
  projectSidebarShortcutLabel,
  projectSidebarTabForPath,
  projectSidebarTabTarget,
  visibleProjectSidebarTabs,
} from "./projectSidebarTabs";
import { cssZoomOf } from "../../../lib/webZoom";
import { CtoAvatar } from "../../cto/avatar/CtoAvatar";
import { useRememberedCtoLook } from "../../cto/ctoLook";
import { BotsCluster } from "../../bots/BotsCluster";
import { BotsTabBadge } from "../../bots/BotsTabBadge";
import { scoutRoute, useMainScout } from "../../bots/useMainScout";
import { BRAND } from "../../../../shared/brand";
import { botBadges } from "../../../../shared/botRegistry";

export { projectSidebarTabForPath };

/**
 * `heldRoute` is set while CTO or History is open: the page you came from,
 * which still owns the sidebar list. Only the open footer item reads as
 * selected; the held tab, or opening a chat from the held Work list, returns
 * to that page.
 */
/** The footer's gap and side padding (`index.css`), for the width it needs. */
const FOOTER_GAP_PX = 2;
const FOOTER_PADDING_PX = 16;
/** A footer label's gap beside its icon (`.ade-project-sidebar-footer-item`). */
const FOOTER_LABEL_GAP_PX = 6;

/**
 * Whether the footer is too narrow for every label. CTO and History go
 * icon-only first (they keep their tooltips), so DAEX Scouts keeps its
 * label, its faces and its count. The width it needs is measured with the
 * hidden labels counted back in, so the answer never flips on its own
 * change. Only a resize of the footer or an item reads it again: no timer.
 */
function useCompactFooter(itemsKey: string): [React.RefCallback<HTMLDivElement>, boolean] {
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  const [compact, setCompact] = useState(false);
  useLayoutEffect(() => {
    if (!element) return undefined;
    const measure = () => {
      let needs = FOOTER_PADDING_PX;
      let count = 0;
      for (const child of Array.from(element.children)) {
        if (!(child instanceof HTMLElement)) continue;
        needs += child.offsetWidth;
        count += 1;
      }
      needs += Math.max(0, count - 1) * FOOTER_GAP_PX;
      for (const label of Array.from(element.querySelectorAll<HTMLElement>("[data-footer-label][data-compact]"))) {
        needs += label.scrollWidth + FOOTER_LABEL_GAP_PX;
      }
      setCompact(needs > element.clientWidth + 0.5);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    for (const child of Array.from(element.children)) observer.observe(child);
    return () => observer.disconnect();
    // `itemsKey`: an item that comes or goes is observed (or dropped) too.
  }, [element, itemsKey]);
  return [setElement, compact];
}

export function ProjectSidebar({ route, heldRoute = null }: { route: string; heldRoute?: string | null }) {
  const navigate = useNavigate();
  const { width, hidden: hiddenByPreference, drawer, drawerOpen } = useProjectSidebarPrefs();
  const setSlotTarget = useProjectSidebarSlotTarget();
  // Select scalars only: the sidebar sits beside every tab page, and a wide
  // selector here would re-render it on every unrelated store write.
  const projectRoot = useAppStore((s) => (s.projectBinding?.kind === "remote" ? s.projectBinding.rootPath : s.project?.rootPath ?? null));
  const bindingKey = useAppStore((s) => s.projectBinding?.key ?? null);
  const workIndicator = useAppStore((s) => s.terminalAttention.indicator);
  const needsYouCount = useAppStore((s) => s.terminalAttention.needsAttentionCount);
  const ctoAwaitingInput = useAppStore((s) => s.ctoAttention.awaitingInput);
  // The CTO entry wears the CTO's own look (the last one its page saw here).
  const rememberedCtoLook = useRememberedCtoLook(useAppStore(selectActiveProjectStateKey));
  // Its place shows the project's main scout: the CTO, until the person makes
  // another scout main. With none (a deleted CTO) the place is gone. The name
  // and look are the registry's, so a rename made anywhere shows here at once.
  const mainScout = useMainScout();
  const otherMain = mainScout.scout?.kind === "bot" ? mainScout.scout : null;
  const ctoLook = mainScout.scout?.look ?? rememberedCtoLook;
  const ctoName = mainScout.scout?.name ?? null;
  const keybindings = useAppStore((s) => s.keybindings);
  const pathname = route.split(/[?#]/, 1)[0] || "/work";
  const activeTab = projectSidebarTabForPath(pathname);
  const heldTab = heldRoute ? projectSidebarTabForPath(heldRoute.split(/[?#]/, 1)[0] || "/work") : null;
  const settingsActive = pathname === "/settings" || pathname.startsWith("/settings/");
  // Settings keeps the docked sidebar open. The saved preference is left
  // alone, so leaving Settings restores the sidebar the way the user had it.
  // The phone-width drawer opens and closes on Settings too: it lies over the
  // page, so the page keeps its width either way.
  const hidden = drawer ? !drawerOpen : hiddenByPreference && !settingsActive;
  const settingsVisible = !isWebClientMode() || WEB_CLIENT_TAB_PATHS.has("/settings");
  const [footerRef, compactFooter] = useCompactFooter(`${settingsVisible ? "settings" : ""}${mainScout.none ? "" : ":main"}`);
  const routeKey = bindingKey ?? (projectRoot ? `local:${projectRoot}` : null);
  // The star pill is a desktop-only nudge, shown under the Work session list.
  // Only while the sidebar shows: a nudge mounted in a hidden sidebar would spend the unasked budget unseen.
  const starPillSlotActive = !hidden && !isWebClientMode() && !heldRoute && activeTab === "/work";

  // The tab a click asked for, shown before the route commits. The tab strip
  // starts its animation on the click, and the new page mounts after it.
  const [pendingTab, setPendingTab] = useState<string | null>(null);
  // Under CTO or History no top tab is selected: the open footer item is
  // the page you are on, even while the held page's list fills the sidebar.
  const shownTab = pendingTab ?? activeTab;
  useEffect(() => {
    setPendingTab(null);
  }, [route]);

  useEffect(() => {
    rememberProjectRoute(routeKey, route);
  }, [route, routeKey]);

  // The drawer closes once a pick inside its list changed the page (a
  // Settings section, a lane), so the page shows. A tab press keeps it open
  // on that tab's list.
  const drawerRouteRef = useRef(route);
  useEffect(() => {
    const previous = drawerRouteRef.current;
    drawerRouteRef.current = route;
    if (!drawer || previous === route) return;
    const tabOf = (value: string) => projectSidebarTabForPath(value.split(/[?#]/, 1)[0] || "/work");
    if (tabOf(previous) === tabOf(route)) setProjectSidebarDrawerOpen(false);
  }, [drawer, route]);

  useEffect(() => {
    if (!drawer || !drawerOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      setProjectSidebarDrawerOpen(false);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [drawer, drawerOpen]);

  const goTo = useCallback(
    (target: string) => {
      // Let the tab strip paint its first frame, then mount the page as a
      // transition so React yields to the animation while it renders.
      window.requestAnimationFrame(() => {
        startTransition(() => {
          void navigate(target);
        });
      });
    },
    [navigate],
  );

  const openTab = useCallback(
    (to: string) => {
      setPendingTab(to);
      // The held tab returns to exactly where you were on it.
      goTo(heldRoute && heldTab === to ? heldRoute : projectSidebarTabTarget(to, projectRoot));
    },
    [goTo, heldRoute, heldTab, projectRoot],
  );

  // The held Work list stays live under CTO: opening a chat from it (the row
  // selects it in the held page) also brings that page back on screen, so the
  // click is never swallowed by the overlay. Native listener, because the list
  // is portalled in and React bubbles portal events to its owner, not here.
  const [bodyElement, setBodyElement] = useState<HTMLDivElement | null>(null);
  const setBodyRef = useCallback((node: HTMLDivElement | null) => {
    setBodyElement(node);
    setSlotTarget(node);
  }, [setSlotTarget]);
  useEffect(() => {
    if (!bodyElement || !heldRoute || heldTab !== "/work") return;
    const onClick = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0) return;
      const target = event.target instanceof Element ? event.target : null;
      const row = target?.closest("[data-session-row], [data-session-row-action]");
      if (!row || target?.closest("[aria-haspopup], [role='menu'], [role='menuitem'], input, textarea")) return;
      void navigate(heldRoute.split(/[?#]/, 1)[0] || "/work");
    };
    bodyElement.addEventListener("click", onClick);
    return () => bodyElement.removeEventListener("click", onClick);
  }, [bodyElement, heldRoute, heldTab, navigate]);

  // A chat picked from the drawer's Work list opens without a route change,
  // so the drawer closes on the row itself.
  useEffect(() => {
    if (!bodyElement || !drawer) return;
    const onClick = (event: MouseEvent) => {
      if (event.button !== 0) return;
      const target = event.target instanceof Element ? event.target : null;
      if (!target?.closest("[data-session-row]")) return;
      // The row's face (`data-session-row-action`) selects the chat; the
      // controls inside it (snooze, settle, menus) keep the drawer open.
      if (target.closest("button, a[href], [aria-haspopup], [role='menu'], [role='menuitem'], input, textarea")) return;
      if (!target.closest("[role='button']")?.hasAttribute("data-session-row-action")) return;
      setProjectSidebarDrawerOpen(false);
    };
    bodyElement.addEventListener("click", onClick);
    return () => bodyElement.removeEventListener("click", onClick);
  }, [bodyElement, drawer]);

  const openSettings = useCallback(() => {
    // The cog is a toggle: from Settings it returns to where you were.
    if (settingsActive) {
      navigate(settingsReturnRoute(routeKey));
      return;
    }
    // Otherwise it reopens the last Settings section of this project.
    const stored = lastSettingsRoute(routeKey)
      ?? (routeKey ? readStoredProjectSettingsRoute(routeKey) : null)
      ?? (projectRoot && projectRoot !== routeKey ? readStoredProjectSettingsRoute(projectRoot) : null);
    navigate(stored ?? "/settings");
  }, [navigate, projectRoot, routeKey, settingsActive]);

  return (
    <>
    {drawer && !hidden ? (
      <button
        type="button"
        className="ade-project-sidebar-scrim"
        aria-label="Close sidebar"
        tabIndex={-1}
        onClick={() => setProjectSidebarDrawerOpen(false)}
      />
    ) : null}
    <aside
      className="ade-project-sidebar relative flex h-full min-h-0 shrink-0 flex-col"
      hidden={hidden}
      style={{ width: drawer ? undefined : width, display: hidden ? "none" : undefined }}
      data-drawer={drawer ? "true" : undefined}
      data-tour="app.sidebar"
      data-testid="project-sidebar"
    >
      <nav className="ade-project-sidebar-tabs shrink-0" aria-label="Project tabs" data-ph-unmask="">
        {visibleProjectSidebarTabs(PROJECT_SIDEBAR_TABS).map((tab) => {
          const active = shownTab === tab.to;
          const attention =
            tab.to === "/work" && workIndicator !== "none"
              ? workIndicator === "running-needs-attention"
                ? "warning"
                : "active"
              : null;
          const shortcut = projectSidebarShortcutLabel(keybindings, tab.keybinding);
          const attentionLabel =
            attention === "warning" && needsYouCount > 0
              ? ` · ${needsYouCount} need${needsYouCount === 1 ? "s" : ""} you`
              : "";
          return (
            <button
              key={tab.to}
              type="button"
              className="ade-project-sidebar-tab"
              data-active={active ? "true" : undefined}
              aria-current={active ? "page" : undefined}
              aria-label={tab.label}
              title={`${tab.label}${attentionLabel}${shortcut ? `  ${shortcut}` : ""}`}
              // The page's code starts to load before the press.
              onPointerEnter={() => preloadRoute(tab.to)}
              onFocus={() => preloadRoute(tab.to)}
              // A tab opens on the press. The click it replaces fires on mouse-up.
              {...pressActivation(() => openTab(tab.to))}
            >
              <span className="relative inline-flex shrink-0">
                <tab.icon size={16} weight={active ? "fill" : "regular"} />
                {attention ? (
                  <span
                    className={cn(
                      "absolute -right-1 -top-1 ade-status-dot",
                      attention === "warning" ? "ade-status-dot-warning" : "ade-status-dot-active",
                    )}
                  />
                ) : null}
              </span>
              <span className="ade-project-sidebar-tab-label">{tab.label}</span>
            </button>
          );
        })}
      </nav>

      <div ref={setBodyRef} className="ade-project-sidebar-body relative flex min-h-0 flex-1 flex-col" />

      {starPillSlotActive ? <StarRepoPill /> : null}
      {starPillSlotActive ? <InviteFriendsPill /> : null}

      <div ref={footerRef} className="ade-project-sidebar-footer shrink-0" data-ph-unmask="" data-compact={compactFooter ? "true" : undefined}>
        {visibleProjectSidebarTabs(PROJECT_SIDEBAR_FOOTER_TABS).map((item) => {
          if (item.to === "/cto" && mainScout.none) return null;
          const mainRoute = item.to === "/cto" && otherMain ? scoutRoute(otherMain.id) : null;
          const active = !mainRoute && activeTab === item.to;
          const waiting = item.to === "/cto" && (otherMain ? botBadges(otherMain).needsYou : ctoAwaitingInput);
          const label = item.to === "/cto" && ctoName ? ctoName : item.label;
          // CTO and History give up their labels first on a narrow sidebar.
          const iconOnly = compactFooter && item.to !== "/bots";

          return (
            <button
              key={item.to}
              type="button"
              className={cn("ade-project-sidebar-footer-item", item.to === "/bots" && "ade-project-sidebar-footer-scouts")}
              data-active={active ? "true" : undefined}
              aria-current={active ? "page" : undefined}
              aria-label={iconOnly ? label : undefined}
              title={item.to === "/bots" ? BRAND.BOTS_NAME : waiting ? `${item.to === "/cto" && ctoName ? ctoName : "The CTO"} is waiting on you` : item.to === "/cto" && ctoName ? `${ctoName}, this project's ${otherMain ? `main ${BRAND.BOT_NOUN}` : "CTO"}` : iconOnly ? label : undefined}
              onPointerEnter={() => preloadRoute(item.to)}
              onFocus={() => preloadRoute(item.to)}
              // Pressing the open item keeps it open (CTO stays on its thread);
              // the held tab above, or a chat in its list, leads back.
              {...pressActivation(() => {
                // CTO and History fill the page; the drawer gets out of their way.
                if (drawer) setProjectSidebarDrawerOpen(false);
                if (active) return;
                if (mainRoute) goTo(mainRoute);
                else openTab(item.to);
              })}
            >
              <span className="relative inline-flex shrink-0">
                {item.to === "/cto"
                  ? <CtoAvatar look={ctoLook} state={waiting ? "waiting" : "idle"} size={15} motion="static" />
                  : item.to === "/bots"
                    ? <BotsCluster size={16} />
                    : <item.icon size={15} weight={active ? "fill" : "regular"} />}
                {waiting ? (
                  <span className="absolute -right-1 -top-1 ade-status-dot ade-status-dot-warning" />
                ) : null}
              </span>
              <span
                className="ade-project-sidebar-footer-label"
                data-footer-label=""
                data-compact={iconOnly ? "true" : undefined}
                aria-hidden={iconOnly || undefined}
              >
                {label}
              </span>
              {item.to === "/bots" ? <BotsTabBadge needsYouOnly className="ml-0" /> : null}
            </button>
          );
        })}
        {/* Help: ADE Tips, "Show me around again", docs. */}
        <HelpMenu
          align="start"
          side="above"
          className="ade-project-sidebar-footer-item ade-project-sidebar-footer-help"
          iconSize={15}
        />
        {settingsVisible ? (
          <button
            type="button"
            className="ade-project-sidebar-footer-item ade-project-sidebar-footer-settings"
            data-active={settingsActive ? "true" : undefined}
            aria-current={settingsActive ? "page" : undefined}
            aria-label="Settings"
            title={settingsActive ? "Back" : "Settings"}
            {...pressActivation(openSettings)}
          >
            <GearSix size={15} weight={settingsActive ? "fill" : "regular"} />
          </button>
        ) : null}
      </div>

      {drawer ? null : <ProjectSidebarResizeHandle />}
    </aside>
    </>
  );
}

function ProjectSidebarResizeHandle() {
  const dragRef = useRef<{ startX: number; startWidth: number } | null>(null);

  const onPointerDown = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = { startX: event.clientX, startWidth: getProjectSidebarPrefs().width };
    document.body.classList.add("ade-project-sidebar-resizing");
  }, []);

  const onPointerMove = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    // The pointer delta is screen px; the sidebar width is layout px.
    setProjectSidebarWidth(drag.startWidth + (event.clientX - drag.startX) / cssZoomOf());
  }, []);

  const endDrag = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return;
    dragRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    document.body.classList.remove("ade-project-sidebar-resizing");
    commitProjectSidebarWidth();
  }, []);

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize sidebar"
      className="ade-project-sidebar-resize"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
    />
  );
}
