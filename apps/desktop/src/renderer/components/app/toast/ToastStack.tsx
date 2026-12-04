import { useEffect, type CSSProperties } from "react";
import { useNoticeCornerHeld } from "./cornerNoticeDock";
import { AnimatePresence, motion, type HTMLMotionProps } from "motion/react";

import { ToastCard } from "../../ui/notice/ToastCard";
import { NOTICE_FLOAT_SURFACE } from "../../ui/notice/noticeTones";
import { FLOATS_OVER_BROWSER_PROPS } from "../../ui/overlayState";
import {
  clearableToasts,
  clearAllToasts,
  dismissToast,
  pauseToast,
  resumeToast,
  useToasts,
  type Toast,
} from "./toastStore";

/**
 * Enter/exit motion for every card in the bottom-right corner — store toasts
 * and the viewport's slot — so they all move the same way.
 */
export const TOAST_MOTION_PROPS = {
  layout: "position",
  initial: { opacity: 0, y: 8, scale: 0.985 },
  animate: { opacity: 1, y: 0, scale: 1 },
  exit: { opacity: 0, x: 18, transition: { duration: 0.14 } },
  transition: { duration: 0.18, ease: [0.2, 0, 0, 1] },
} as const satisfies HTMLMotionProps<"div">;

/**
 * Starts at the newest card (`column-reverse`). The padding leaves room for the
 * cards' shadows and exit slide; a host at the window's right edge limits it
 * (`--toast-room-right`), so nothing can scroll sideways. Cards fade out below
 * "Clear all".
 */
const CARD_SCROLLER_STYLE = {
  display: "flex",
  flexDirection: "column-reverse",
  minHeight: 0,
  overflowY: "auto",
  overflowX: "hidden",
  overscrollBehavior: "contain",
  scrollbarWidth: "none",
  padding: "16px var(--toast-room-right, 40px) 12px 40px",
  margin: "-16px calc(-1 * var(--toast-room-right, 40px)) -12px -40px",
  maskImage: "linear-gradient(to bottom, transparent, #000 16px)",
} as const satisfies CSSProperties;

/**
 * Renders the shared toast store through the one `ToastCard`. Mounted inside
 * AppShell's bottom-right viewport; the viewport is `pointer-events-none`, so
 * each card re-enables pointer events itself. Oldest first, so the newest toast
 * sits closest to the corner. "Clear all" sits above the oldest card while
 * there is more than one to clear. When the cards are taller than the host,
 * they scroll under it, so it never leaves the window.
 */
export function ToastStack() {
  const toasts = useToasts();
  return (
    <>
      <AnimatePresence initial={false}>
        {clearableToasts(toasts).length > 1 ? (
          <motion.div
            key="clear-all"
            {...TOAST_MOTION_PROPS}
            style={{ display: "flex", justifyContent: "flex-end", flexShrink: 0, zIndex: 1 }}
          >
            <button
              type="button"
              className="ade-notice-btn"
              data-variant="float"
              onClick={clearAllToasts}
              {...FLOATS_OVER_BROWSER_PROPS}
              style={{
                ...NOTICE_FLOAT_SURFACE,
                pointerEvents: "auto",
                height: 26,
                padding: "0 12px",
                borderRadius: 999,
                border: "1px solid var(--color-border)",
                fontFamily: "var(--font-sans)",
                fontSize: 12,
                fontWeight: 500,
                color: "var(--color-secondary-fg)",
                cursor: "pointer",
              }}
            >
              Clear all
            </button>
          </motion.div>
        ) : null}
      </AnimatePresence>
      <motion.div layoutScroll style={CARD_SCROLLER_STYLE}>
        <div style={{ display: "flex", flexDirection: "column", gap: 8, flexShrink: 0 }}>
          <AnimatePresence initial={false}>
            {toasts.map((toast) => (
              <motion.div key={toast.id} {...TOAST_MOTION_PROPS}>
                <ToastStackCard toast={toast} />
              </motion.div>
            ))}
          </AnimatePresence>
        </div>
      </motion.div>
    </>
  );
}

/**
 * One card, and the only place that can say a toast is really on screen.
 *
 * Split out of the map purely so `onRendered` can be an effect: it has to run
 * after React commits this card, which is the difference between "queued" and
 * "shown" for the callers that report delivery upstream.
 */
function ToastStackCard({ toast }: { toast: Toast }) {
  const onRendered = toast.onRendered;
  // Held (a browser page covers both notice corners): the card stays mounted
  // but is not on screen, so it is not delivered yet.
  const held = useNoticeCornerHeld();
  useEffect(() => {
    if (!held) onRendered?.();
  }, [held, onRendered]);
  // A card can go away under the pointer (dismissed, or the stack held) with
  // no mouse-leave: drop its hover pause so the countdown is not stuck. A hold
  // still keeps it stopped.
  const toastId = toast.id;
  useEffect(() => () => resumeToast(toastId), [toastId]);
  useEffect(() => {
    if (held) resumeToast(toastId);
  }, [held, toastId]);

  return (
    <ToastCard
      model={toast}
      onMouseEnter={() => pauseToast(toast.id)}
      onMouseLeave={() => resumeToast(toast.id)}
      onClose={() => {
        toast.onClose?.();
        dismissToast(toast.id);
      }}
      onAction={(action) => {
        if (!action.keepOpen) dismissToast(toast.id);
      }}
    />
  );
}
