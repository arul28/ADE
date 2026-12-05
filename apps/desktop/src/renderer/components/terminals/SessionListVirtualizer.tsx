import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import { flushSync } from "react-dom";
import { isInParkedSurface } from "../../lib/parkedSurface";

type VisibilityCallback = (visible: boolean) => void;

type SessionListViewportContextValue = {
  active: boolean;
  observe: (el: Element, cb: VisibilityCallback) => () => void;
};

const INACTIVE_VIEWPORT_CONTEXT: SessionListViewportContextValue = {
  active: false,
  observe: () => () => {},
};

const SessionListViewportContext = createContext<SessionListViewportContextValue>(INACTIVE_VIEWPORT_CONTEXT);

const OVERSCAN_PX = 420;
/** Average compact SessionCard height + 4px row gap (used only before first measurement). */
const DEFAULT_ROW_HEIGHT_PX = 54;

/** Maps each virtualized chunk container element to a synchronous reveal trigger. */
const placeholderRevealers = new WeakMap<Element, () => void>();

/**
 * Synchronously mounts a collapsed `VirtualizedSessionChunk` placeholder so
 * keyboard shortcuts (`workShortcuts.ts`) can scroll to and activate an
 * off-screen session row with its real click handler and runtime pin.
 */
export function revealVirtualizedSessionPlaceholder(placeholder: Element): boolean {
  const reveal = placeholderRevealers.get(placeholder);
  if (!reveal) return false;
  reveal();
  return true;
}

/**
 * Parked tabs (`content-visibility: hidden`) and collapsed sidebars (`<aside hidden>`)
 * both collapse layout geometry to 0; skip layout reads and IO transitions in both.
 */
function isHiddenOrParked(el: Element): boolean {
  return isInParkedSurface(el) || el.closest("[hidden]") != null;
}

/**
 * Shared viewport observer for the Work session sidebar.
 *
 * On large projects (hundreds of sessions across many lanes), mounting every
 * `SessionCard` at once puts 10k–15k DOM nodes into the kept-alive Work tab.
 * One shared `IntersectionObserver` rooted on `listScrollRef` lets off-screen
 * chunks of cards collapse to a single height-preserving placeholder `<div>`,
 * cutting sidebar DOM by ~90% while keeping smooth scrolling, keyboard
 * navigation, and Shift+click range selection intact.
 *
 * Starts active on first paint whenever `enabled` and `IntersectionObserver`
 * are present (so large sidebars never mount and immediately unmount hundreds
 * of cards), then falls back synchronously before paint if a test DOM has no
 * layout box (`clientHeight === 0` while visible). Ignores callbacks while the
 * Work surface is parked (`content-visibility: hidden`) or the sidebar is
 * collapsed (`[hidden]`).
 */
export function SessionListViewportProvider({
  scrollContainerRef,
  enabled,
  children,
}: {
  scrollContainerRef: RefObject<HTMLDivElement | null>;
  enabled: boolean;
  children: React.ReactNode;
}) {
  const [hasLayoutBox, setHasLayoutBox] = useState(() => typeof IntersectionObserver === "function");
  const observerRef = useRef<IntersectionObserver | null>(null);
  const callbacksRef = useRef(new Map<Element, VisibilityCallback>());

  useLayoutEffect(() => {
    if (!enabled || typeof IntersectionObserver !== "function") return;
    const root = scrollContainerRef.current;
    if (!root) return;
    if (!isHiddenOrParked(root) && root.clientHeight === 0) {
      setHasLayoutBox(false);
    } else {
      setHasLayoutBox(true);
    }
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      if (isInParkedSurface(root)) return;
      if (root.clientHeight > 0 || root.closest("[hidden]") != null) {
        setHasLayoutBox(true);
      }
    });
    ro.observe(root);
    return () => ro.disconnect();
  }, [enabled, scrollContainerRef]);

  const active = enabled && hasLayoutBox && typeof IntersectionObserver === "function";

  useEffect(() => {
    if (!active) {
      observerRef.current?.disconnect();
      observerRef.current = null;
      return;
    }
    const root = scrollContainerRef.current;
    if (!root) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (isHiddenOrParked(root)) return;
        const callbacks = callbacksRef.current;
        for (const entry of entries) {
          const cb = callbacks.get(entry.target);
          if (cb) cb(entry.isIntersecting);
        }
      },
      { root, rootMargin: `${OVERSCAN_PX}px 0px`, threshold: 0 },
    );
    observerRef.current = io;
    for (const el of callbacksRef.current.keys()) {
      io.observe(el);
    }
    return () => {
      io.disconnect();
      if (observerRef.current === io) observerRef.current = null;
    };
  }, [active, scrollContainerRef]);

  const observe = useCallback((el: Element, cb: VisibilityCallback) => {
    callbacksRef.current.set(el, cb);
    observerRef.current?.observe(el);
    return () => {
      callbacksRef.current.delete(el);
      observerRef.current?.unobserve(el);
    };
  }, []);

  const value = useMemo<SessionListViewportContextValue>(
    () => (active ? { active: true, observe } : INACTIVE_VIEWPORT_CONTEXT),
    [active, observe],
  );

  return (
    <SessionListViewportContext.Provider value={value}>
      {children}
    </SessionListViewportContext.Provider>
  );
}

/**
 * Renders a contiguous chunk of session cards only while near the scroll
 * viewport (or while `forceMounted` is true for selected / top-of-list rows).
 * When off-screen, renders a single height-preserving placeholder `<div>`
 * carrying `data-virtual-session-ids` so Shift+click range selection still
 * spans virtualized rows in exact DOM order.
 */
export function VirtualizedSessionChunk({
  sessionIds,
  forceMounted,
  defaultMounted = false,
  estimatedRowHeightPx = DEFAULT_ROW_HEIGHT_PX,
  render,
}: {
  sessionIds: readonly string[];
  forceMounted: boolean;
  defaultMounted?: boolean;
  estimatedRowHeightPx?: number;
  render: () => React.ReactNode;
}) {
  const viewport = useContext(SessionListViewportContext);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [visible, setVisible] = useState(defaultMounted);
  const measuredHeightRef = useRef<number | null>(null);

  const shouldRender = !viewport.active || forceMounted || visible;

  useEffect(() => {
    if (!viewport.active) return;
    const el = containerRef.current;
    if (!el) return;
    placeholderRevealers.set(el, () => {
      flushSync(() => setVisible(true));
    });
    const unobserve = viewport.observe(el, (nextVisible) => {
      if (!nextVisible && !isHiddenOrParked(el)) {
        const h = el.offsetHeight;
        if (h > 0) measuredHeightRef.current = h;
      }
      setVisible((prev) => (prev === nextVisible ? prev : nextVisible));
    });
    return () => {
      placeholderRevealers.delete(el);
      unobserve();
    };
  }, [viewport]);

  if (!viewport.active) {
    return <>{render()}</>;
  }

  const estimatedHeight = measuredHeightRef.current ?? Math.max(estimatedRowHeightPx, sessionIds.length * estimatedRowHeightPx);

  return (
    <div
      ref={containerRef}
      className="flex flex-col gap-1"
      data-virtual-session-ids={shouldRender ? undefined : sessionIds.join("\n")}
      style={shouldRender ? undefined : { minHeight: estimatedHeight }}
    >
      {shouldRender ? render() : null}
    </div>
  );
}
