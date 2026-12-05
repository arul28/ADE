import { prefersReducedMotion } from "../chat/launch/chatLaunchDock";

/** Slides the start switch's highlight from where it was to the picked option. */
export function slideStartModeThumb(pill: Element | null, from: DOMRect | null): void {
  const thumb = pill?.querySelector<HTMLElement>("[data-start-thumb]");
  const at = thumb?.getBoundingClientRect();
  if (!thumb || !from || !at || !at.width || !from.width || prefersReducedMotion()) return;
  if (Math.abs(from.left - at.left) < 1) return;
  thumb.animate(
    [
      { transform: `translateX(${from.left - at.left}px) scaleX(${from.width / at.width})`, transformOrigin: "left" },
      { transform: "none", transformOrigin: "left" },
    ],
    { duration: 260, easing: "cubic-bezier(0.3, 0, 0.1, 1)" },
  );
}
