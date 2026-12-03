/**
 * DAEX's display zoom, as Settings and the View menu show it. Shared because
 * main sizes a window by it too (the quick prompt pop-up).
 *
 * A displayed "100%" renders 10% larger than Electron's own 100%.
 */
export const ZOOM_OFFSET = 10;
export const DEFAULT_ZOOM = 100;

/**
 * Effective render factor for a display percentage. Because of the +10% offset,
 * a displayed 100% renders at factor 1.1, 70% at 0.8, 150% at 1.6, etc.
 */
export function zoomFactorForDisplay(displayZoom: number): number {
  return (Math.trunc(displayZoom) + ZOOM_OFFSET) / 100;
}
