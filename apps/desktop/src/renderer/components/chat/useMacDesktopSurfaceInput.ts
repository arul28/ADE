import {
  useEffect,
  useRef,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type WheelEvent as ReactWheelEvent,
} from "react";
import type { UseMacDesktopRealInput } from "./useMacDesktopRealInput";

/**
 * Routes the screen surface's DOM input to the real-input hook, which sends it
 * only while this view holds the lease. Take over is a button
 * (`ScreenTakeOver`), never a click on the picture.
 *
 * Input reaches the surface as DOM events, on purpose. The decoder's canvas
 * is a React portal into a host node parked inside the surface. A portal's
 * synthetic events bubble through the React tree, to the portal's owner, and
 * never through the surface that is its DOM parent. Native listeners follow
 * the DOM, where the canvas really is.
 */
export function useMacDesktopSurfaceInput(
  surfaceNode: HTMLElement | null,
  realInput: UseMacDesktopRealInput,
  /** The screen has a pointer of its own: a scroll goes there only, and never moves the pane too. */
  ownsScroll: boolean,
): void {
  const latest = useRef({ realInput, ownsScroll });
  latest.current = { realInput, ownsScroll };

  useEffect(() => {
    const node = surfaceNode;
    if (!node) return;
    const driving = () => node.dataset.control === "user";
    const onPointerDown = (event: PointerEvent) => latest.current.realInput.onPointerDown(event as unknown as ReactPointerEvent<HTMLDivElement>);
    const onPointerMove = (event: PointerEvent) => latest.current.realInput.onPointerMove(event as unknown as ReactPointerEvent<HTMLDivElement>);
    const onPointerUp = (event: PointerEvent) => latest.current.realInput.onPointerUp(event as unknown as ReactPointerEvent<HTMLDivElement>);
    const onPointerLeave = () => latest.current.realInput.onPointerLeave();
    const onWheel = (event: WheelEvent) => {
      if (driving() && latest.current.ownsScroll) event.preventDefault();
      latest.current.realInput.onWheel(event as unknown as ReactWheelEvent<HTMLDivElement>);
    };
    const onKeyDown = (event: KeyboardEvent) => latest.current.realInput.onKeyDown(event as unknown as ReactKeyboardEvent<HTMLDivElement>);
    const onContextMenu = (event: MouseEvent) => {
      if (driving()) event.preventDefault();
    };
    node.addEventListener("pointerdown", onPointerDown);
    node.addEventListener("pointermove", onPointerMove);
    node.addEventListener("pointerup", onPointerUp);
    node.addEventListener("pointerleave", onPointerLeave);
    // Non-passive: a scroll forwarded to the lane must not also scroll the pane.
    node.addEventListener("wheel", onWheel, { passive: false });
    node.addEventListener("keydown", onKeyDown);
    node.addEventListener("contextmenu", onContextMenu);
    return () => {
      node.removeEventListener("pointerdown", onPointerDown);
      node.removeEventListener("pointermove", onPointerMove);
      node.removeEventListener("pointerup", onPointerUp);
      node.removeEventListener("pointerleave", onPointerLeave);
      node.removeEventListener("wheel", onWheel);
      node.removeEventListener("keydown", onKeyDown);
      node.removeEventListener("contextmenu", onContextMenu);
    };
  }, [surfaceNode]);
}
