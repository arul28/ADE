import { isInParkedSurface } from "./parkedSurface";

/** Marks the lane filter field; several Lanes pages can be mounted at once, so it is no id. */
export const LANES_FILTER_INPUT_ATTRIBUTE = "data-lanes-filter-input";

/**
 * Focuses the lane filter of the Lanes page on screen (the command palette's
 * "Focus Lane Filter"). Several Lanes pages stay mounted, one per kept
 * project: the field of a parked page is skipped (`isInParkedSurface`).
 * Answers whether one took focus.
 *
 * It lives outside the Lanes folder so the app shell can call it without
 * loading the Lanes page's code at start.
 */
export function focusShownLanesFilter(): boolean {
  for (const input of document.querySelectorAll<HTMLInputElement>(`input[${LANES_FILTER_INPUT_ATTRIBUTE}]`)) {
    if (isInParkedSurface(input)) continue;
    input.focus();
    input.select();
    return true;
  }
  return false;
}
