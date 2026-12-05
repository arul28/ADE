import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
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

/**
 * Shared viewport observer for the Work session sidebar.
 *
 * On large projects (hundreds of sessions across many lanes), mounting every
 * `SessionCard` at once puts 10k–15k DOM nodes into the kept-alive Work tab.
 * One shared `IntersectionObserver` rooted on `listScrollRef` lets off-screen
 * chunks of cards collapse to a single height-preserving placeholder `<div>`,
 * cutting sidebar DOM by ~90% while keeping smooth scrolling and Shift+click
 * range selection intact.
 *
 * Automatically stays inactive when `enabled` is false (small projects) or
 * when the scroll root has no layout box (`clientHeight === 0`, e.g. JSDOM
 * unit tests), and ignores callbacks while the Work surface is parked
 * (`content-visibility: hidden`) so tab switches never unmount visible cards.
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
  const [hasLayoutBox, setHasLayoutBox] = useState(false);
  const observerRef = useRef<IntersectionObserver | null>(null);
  const callbacksRef = useRef(new Map<Element, VisibilityCallback>());

  useEffect(() => {
    if (!enabled) {
      setHasLayoutBox(false);
      return;
    }
    const root = scrollContainerRef.current;
    if (!root) return;
    const syncLayout = () => {
      if (isInParkedSurface(root)) return;
      const ready = root.clientHeight > 0;
      setHasLayoutBox((prev) => (prev === ready ? prev : ready));
    };
    syncLayout();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(syncLayout);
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
        if (isInParkedSurface(root)) return;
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
    return viewport.observe(el, (nextVisible) => {
      if (!nextVisible && !isInParkedSurface(el)) {
        const h = el.offsetHeight;
        if (h > 0) measuredHeightRef.current = h;
      }
      setVisible((prev) => (prev === nextVisible ? prev : nextVisible));
    });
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
