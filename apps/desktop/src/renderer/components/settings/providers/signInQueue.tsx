/**
 * Signing in on several computers, one after another: the sheet of the first
 * opens, and each one that ends signed in (or skipped) opens the next. Closing
 * a sheet stops there; the computers already signed in stay so.
 */
import { createContext, useCallback, useRef, useState, type ReactNode } from "react";

/** What a sign-in sheet shows about its queue; null: a sign-in of its own. */
export const SignInQueueContext = createContext<{ at: number; total: number; /** The sheet closes next, and the queue goes on. */ skip: () => void } | null>(null);

export function useSignInQueue<T>(): {
  current: T | null;
  open: (targets: readonly T[]) => void;
  /** The current one ended. */
  end: (signedIn: boolean) => void;
  /** `children` is the current one's sheet. */
  frame: (children: ReactNode) => ReactNode;
} {
  const [queue, setQueue] = useState<{ targets: readonly T[]; at: number } | null>(null);
  const next = useCallback(() => setQueue((now) => (now && now.at + 1 < now.targets.length ? { ...now, at: now.at + 1 } : null)), []);
  const open = useCallback((targets: readonly T[]) => setQueue(targets.length ? { targets, at: 0 } : null), []);
  const skipping = useRef(false);
  const skip = useCallback(() => { skipping.current = true; }, []);
  const end = useCallback((signedIn: boolean) => {
    const goesOn = signedIn || skipping.current;
    skipping.current = false;
    if (goesOn) next();
    else setQueue(null);
  }, [next]);
  const total = queue?.targets.length ?? 0;
  return {
    current: queue?.targets[queue.at] ?? null,
    open,
    end,
    frame: (children) => (
      <SignInQueueContext.Provider key={queue?.at} value={queue && total > 1 ? { at: queue.at + 1, total, skip } : null}>{children}</SignInQueueContext.Provider>
    ),
  };
}
