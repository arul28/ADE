import { useEffect, useState } from "react";
import type { QuickPromptStatus } from "../../../shared/quickPrompt";

/**
 * The quick prompt's key state for Settings and the "key is taken" banner.
 *
 * `ask: false` (the banner, mounted in every window) makes no call: main
 * pushes the status only while the quick prompt is on or when it changes, and
 * the preload hands over the last push. `ask: true` (Settings › Keyboard)
 * reads it once too, since Settings shows the card when it is off.
 */
export function useQuickPromptStatus(options: { ask: boolean; skip?: boolean }) {
  const [status, setStatus] = useState<QuickPromptStatus | null>(null);
  const { ask, skip = false } = options;
  useEffect(() => {
    const bridge = skip ? null : window.ade?.quickPrompt;
    if (typeof bridge?.onStatus !== "function") return undefined;
    let alive = true;
    if (ask) void bridge.getStatus().then((next) => { if (alive) setStatus(next); }).catch(() => undefined);
    const off = bridge.onStatus((next) => { if (alive) setStatus(next); });
    return () => {
      alive = false;
      off();
    };
  }, [ask, skip]);
  return [status, setStatus] as const;
}
