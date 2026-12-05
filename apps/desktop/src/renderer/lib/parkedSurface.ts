import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from "react";

/**
 * Project and route surfaces stay mounted while another one is on screen
 * ("parked") so switching back is instant.
 *
 * A parked surface is hidden with `content-visibility: hidden`: it keeps its
 * rendering state, leaves hit-testing and focus, and stops its animations, and
 * it toggles in a few milliseconds. Do not hide one with `inert`,
 * `pointer-events: none`, or a `[attr] *` rule — each of those restyles every
 * element of the surface, which froze project switches for hundreds of
 * milliseconds when a surface held a long chat. A browser without
 * `content-visibility` (an old one serving the web client) falls back to
 * `inert`.
 */
export const PARKED_SURFACE_ATTRIBUTE = "data-ade-surface-hidden";

const SUPPORTS_CONTENT_VISIBILITY =
  typeof CSS !== "undefined" && typeof CSS.supports === "function" && CSS.supports("content-visibility", "hidden");

const PARKED_STYLE: CSSProperties = {
  position: "absolute",
  inset: 0,
  zIndex: -1,
  opacity: 0,
  ...(SUPPORTS_CONTENT_VISIBILITY ? { contentVisibility: "hidden" } : { pointerEvents: "none" }),
};

/** Props for a surface root that may be parked. */
export function parkedSurfaceProps(parked: boolean) {
  return {
    "aria-hidden": parked,
    "data-ade-animation-state": parked ? "paused" : "running",
    [PARKED_SURFACE_ATTRIBUTE]: parked ? "" : undefined,
    style: parked ? PARKED_STYLE : undefined,
  };
}

/**
 * Parking drops focus from inside the surface, as `inert` did. `mountKey`
 * re-runs it when the surface element itself mounts or remounts.
 */
export function useParkedSurfaceFocus(
  ref: RefObject<HTMLElement | null>,
  parked: boolean,
  mountKey?: unknown,
): void {
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    if (!SUPPORTS_CONTENT_VISIBILITY) {
      node.toggleAttribute("inert", parked);
      return;
    }
    if (!parked) return;
    const focused = node.ownerDocument.activeElement;
    if (focused instanceof HTMLElement && node.contains(focused)) focused.blur();
  }, [parked, ref, mountKey]);
}

/** True when `element` sits in a parked (or inert) surface, so it is not on screen. */
export function isInParkedSurface(element: Element): boolean {
  return element.closest(`[inert], [${PARKED_SURFACE_ATTRIBUTE}]`) != null;
}

type UnparkEntry = {
  element: Element;
  wasParked: boolean;
  onUnparked: () => void;
};

const unparkEntries = new Set<UnparkEntry>();
let unparkObserver: MutationObserver | null = null;

function syncUnparkObserver(): void {
  if (unparkEntries.size === 0) {
    unparkObserver?.disconnect();
    unparkObserver = null;
    return;
  }
  if (unparkObserver || typeof MutationObserver === "undefined" || typeof document === "undefined" || !document.documentElement) {
    return;
  }
  unparkObserver = new MutationObserver(() => {
    for (const entry of Array.from(unparkEntries)) {
      if (!entry.element.isConnected) continue;
      const nowParked = isInParkedSurface(entry.element);
      if (entry.wasParked && !nowParked) {
        entry.wasParked = false;
        entry.onUnparked();
      } else {
        entry.wasParked = nowParked;
      }
    }
  });
  unparkObserver.observe(document.documentElement, {
    subtree: true,
    attributes: true,
    attributeFilter: [PARKED_SURFACE_ATTRIBUTE, "inert"],
  });
}

/**
 * Calls `onUnparked` whenever `element` transitions out of a parked (`data-ade-surface-hidden`)
 * or `inert` ancestor. Backed by one shared document `MutationObserver` so
 * ResizeObservers that skip work while parked can replay missed layouts on return.
 */
export function observeSurfaceUnparked(element: Element, onUnparked: () => void): () => void {
  const entry: UnparkEntry = {
    element,
    wasParked: isInParkedSurface(element),
    onUnparked,
  };
  unparkEntries.add(entry);
  syncUnparkObserver();
  return () => {
    unparkEntries.delete(entry);
    syncUnparkObserver();
  };
}

/**
 * True while the device pane whose body is in `ref` is off screen, so it
 * stops its stream and its reads. A parked surface (another project or tab on
 * screen) reports as not intersecting but is not off screen here: it keeps its
 * stream, so switching back shows it live.
 *
 * Only the pane's own place on screen counts, never the window's. Pausing on
 * `document.visibilityState` went "hidden" on macOS whenever another app's
 * window covered this one, and the matching `visibilitychange` did not
 * reliably fire on the way back: a pane opened behind another window sat on
 * its loading card forever. Closing the pane unmounts it, which stops it.
 *
 * `parked: true` counts a parked surface as off screen too, for a pane that
 * resumes at once (the ADE Cloud iPhone only pauses its painting).
 */
export function usePaneOffScreen(ref: RefObject<Element | null>, options: { parked?: boolean } = {}): boolean {
  const parked = options.parked === true;
  const [offScreen, setOffScreen] = useState(false);
  useEffect(() => {
    const node = ref.current;
    if (!node || typeof IntersectionObserver !== "function") return undefined;
    const observer = new IntersectionObserver((entries) => {
      const entry = entries[0];
      if (entry) setOffScreen(!entry.isIntersecting && (parked || !isInParkedSurface(node)));
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [parked, ref]);
  return offScreen;
}

/**
 * Calls `onHidden` when the element in `ref` goes off screen because its
 * surface was parked (another app tab or project tab is showing) or hidden.
 * For anything that floats in a viewport layer outside its surface (a popover,
 * a comment box) and would otherwise stay up over whatever is shown instead.
 * Observes only while `enabled`, so a closed popover costs nothing.
 */
export function useOnSurfaceHidden(
  ref: { current: Element | null },
  enabled: boolean,
  onHidden: () => void,
): void {
  const onHiddenRef = useRef(onHidden);
  onHiddenRef.current = onHidden;
  useEffect(() => {
    const node = ref.current;
    if (!enabled || !node || typeof IntersectionObserver !== "function") return undefined;
    const observer = new IntersectionObserver((entries) => {
      const entry = entries[entries.length - 1];
      if (!entry || entry.isIntersecting) return;
      if (isInParkedSurface(node) || node.getClientRects().length === 0) onHiddenRef.current();
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [enabled, ref]);
}
