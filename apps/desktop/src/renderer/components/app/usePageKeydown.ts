import { useEffect, useRef } from "react";
import { useProjectPageShown } from "../../lib/projectPageShown";

export type PageKeydownOptions = {
  /** Where to listen. Default `window`. */
  target?: "window" | "document";
  /** Listen in the capture phase. Default false. */
  capture?: boolean;
  /** The component's own condition (a menu that is open, a pane that is focused). Default true. */
  enabled?: boolean;
};

/**
 * A key handler of a project page: it listens only while the page is on
 * screen (`useProjectPageShown`) and `enabled`, so a page kept mounted behind
 * another project never answers that project's keys. Outside a project page
 * the page reads shown, so only `enabled` decides. The latest `handler` runs;
 * it need not be memoised.
 */
export function usePageKeydown(handler: (event: KeyboardEvent) => void, options: PageKeydownOptions = {}): void {
  const { target = "window", capture = false, enabled = true } = options;
  const pageShown = useProjectPageShown();
  const handlerRef = useRef(handler);
  handlerRef.current = handler;
  const listening = pageShown && enabled;
  useEffect(() => {
    if (!listening) return undefined;
    const node: Window | Document = target === "document" ? document : window;
    const onKeyDown = (event: Event) => handlerRef.current(event as KeyboardEvent);
    node.addEventListener("keydown", onKeyDown, capture);
    return () => node.removeEventListener("keydown", onKeyDown, capture);
  }, [capture, listening, target]);
}
