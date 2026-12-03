import { useCallback, useEffect, useRef } from "react";
import { useLatestCallback } from "../lib/stableIdentity";

/** How long the pointer or keyboard focus must rest on a row before it counts. */
export const INTENT_DWELL_MS = 250;

/**
 * Intent to open a row: `onIntent(target)` runs once the pointer or keyboard
 * focus has rested on it for `dwellMs`. Moving to another row restarts the
 * wait; leaving, blurring or unmounting cancels it, so sweeping the pointer
 * across a list runs nothing. Returns one stable `setIntent` for every row:
 * pass the row's target on enter/focus and `null` on leave/blur
 * (`intentTargetProps` wires the four events).
 */
export function useIntentTarget<Target>(
  onIntent: (target: Target) => void,
  dwellMs: number = INTENT_DWELL_MS,
): (target: Target | null) => void {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latestOnIntent = useLatestCallback(onIntent);
  const cancel = useCallback(() => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
  }, []);
  useEffect(() => cancel, [cancel]);
  return useCallback(
    (target: Target | null) => {
      cancel();
      if (target === null) return;
      timer.current = setTimeout(() => {
        timer.current = null;
        latestOnIntent(target);
      }, dwellMs);
    },
    [cancel, dwellMs, latestOnIntent],
  );
}

/**
 * The row events for `setIntent`. A pointer leaving a row that still has
 * keyboard focus keeps the intent, and so does a blur while the pointer is
 * still on it.
 */
export function intentTargetProps<Target>(setIntent: (target: Target | null) => void, target: Target) {
  return {
    onPointerEnter: () => setIntent(target),
    onPointerLeave: (event: { currentTarget: Element }) => {
      if (!event.currentTarget.contains(document.activeElement)) setIntent(null);
    },
    onFocus: () => setIntent(target),
    onBlur: (event: { currentTarget: Element }) => {
      if (!event.currentTarget.matches(":hover")) setIntent(null);
    },
  };
}
