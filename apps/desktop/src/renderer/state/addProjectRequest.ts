import { useEffect } from "react";

/**
 * One ask to open Home's Add project window from outside Home: setup's "Open a
 * project from GitHub" presses it before Home exists, so the ask waits until
 * Home mounts and takes it once.
 */
let pending = false;
const listeners = new Set<() => void>();

export function requestAddProject(): void {
  pending = true;
  for (const listener of [...listeners]) listener();
}

/** Home takes the ask: `open` runs once per request. */
export function useAddProjectRequest(open: () => void): void {
  useEffect(() => {
    const take = () => {
      if (!pending) return;
      pending = false;
      open();
    };
    listeners.add(take);
    take();
    return () => {
      listeners.delete(take);
    };
  }, [open]);
}
