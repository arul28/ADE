import React from "react";
import { Link as LinkIcon } from "@phosphor-icons/react";

import {
  buildDeeplink,
  describeTarget,
  looksLikeAdeDeeplink,
  parseDeeplink,
} from "../../../shared/deeplinks";
import { isWebClientMode } from "../../lib/webClientMode";
import {
  isClipboardDeeplinkSuppressed,
  subscribeClipboardDeeplinkSuppressed,
  suppressClipboardDeeplink,
} from "../../lib/clipboardDeeplinkSuppression";
import { APP_BANNER_PRIORITY, useAppBanner } from "../ui/notice";

const AUTO_DISMISS_MS = 10_000;
const CLIPBOARD_PILL_OPTIONS = {
  placement: "floating",
  priority: APP_BANNER_PRIORITY.updatePrompt,
} as const;

/**
 * Watches the system clipboard when the DAEX window gains focus. If the
 * clipboard holds a `daex://` / `ade://` or `https://ade-app.dev/open` URL
 * copied outside DAEX that we haven't already prompted on, shows a compact
 * floating pill offering to open it and auto-dismisses after 10 seconds.
 *
 * Links copied inside DAEX are ignored: both programmatic copies (via
 * `suppressClipboardDeeplink`) and any copy present when the window loses focus
 * or fires a `copy` event are recorded so switching away to paste and returning
 * never prompts for your own link.
 *
 * Desktop only — in a browser tab, speculative `clipboard.readText()` triggers
 * permission callouts on every focus.
 */
export function ClipboardDeeplinkBanner(): null {
  const [candidate, setCandidate] = React.useState<{
    url: string;
    label: string;
  } | null>(null);
  // Tracks the clipboard value seen when DAEX last gained focus so `blur` only
  // suppresses links newly copied while DAEX was focused.
  const clipboardOnFocusRef = React.useRef<string>("");

  React.useEffect(() => {
    if (isWebClientMode()) return;
    const readApi = (window.ade?.app as { readClipboardText?: () => Promise<string> } | undefined)
      ?.readClipboardText;
    if (typeof readApi !== "function") return;

    const recordOwnClipboard = async (onlyIfChangedSinceFocus: boolean) => {
      try {
        const raw = await readApi();
        const text = raw?.trim() ?? "";
        if (!text || !looksLikeAdeDeeplink(text)) return;
        if (onlyIfChangedSinceFocus && text === clipboardOnFocusRef.current) return;
        suppressClipboardDeeplink(text);
      } catch {
        // ignore
      }
    };

    const check = async () => {
      try {
        const raw = await readApi();
        const text = raw?.trim() ?? "";
        clipboardOnFocusRef.current = text;
        if (!text || !looksLikeAdeDeeplink(text)) {
          setCandidate(null);
          return;
        }
        const parsed = parseDeeplink(text);
        if (!parsed.ok) {
          setCandidate(null);
          return;
        }
        if (isClipboardDeeplinkSuppressed(text)) {
          setCandidate(null);
          return;
        }
        setCandidate({ url: text, label: describeTarget(parsed.target) });
      } catch {
        // ignore
      }
    };

    void check();
    const onFocus = () => {
      void check();
    };
    const onBlur = () => {
      // Suppress any DAEX link newly copied while DAEX had focus (e.g. via
      // native context menus) so returning after pasting elsewhere stays quiet.
      void recordOwnClipboard(true);
    };
    const onCopy = () => {
      // Defer one tick so the browser/OS finishes writing the selection.
      window.setTimeout(() => { void recordOwnClipboard(false); }, 0);
    };
    const stopSuppressed = subscribeClipboardDeeplinkSuppressed((url) => {
      setCandidate((current) => (current?.url === url ? null : current));
    });

    window.addEventListener("focus", onFocus);
    window.addEventListener("blur", onBlur);
    document.addEventListener("copy", onCopy);
    return () => {
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("blur", onBlur);
      document.removeEventListener("copy", onCopy);
      stopSuppressed();
    };
  }, []);

  // Auto-dismiss the floating pill after a short window and remember the URL so
  // subsequent window focus events do not pop the same link back up.
  React.useEffect(() => {
    if (!candidate) return;
    const url = candidate.url;
    const timer = window.setTimeout(() => {
      suppressClipboardDeeplink(url);
      setCandidate((current) => (current?.url === url ? null : current));
    }, AUTO_DISMISS_MS);
    return () => window.clearTimeout(timer);
  }, [candidate]);

  const onOpen = () => {
    if (!candidate) return;
    const opener = window.ade?.app?.openExternal;
    if (typeof opener === "function") {
      const parsed = parseDeeplink(candidate.url);
      const url = parsed.ok ? buildDeeplink(parsed.target, { form: "ade" }) : candidate.url;
      void opener(url).catch(() => {});
    }
    suppressClipboardDeeplink(candidate.url);
    setCandidate(null);
  };

  const onDismiss = () => {
    if (!candidate) return;
    suppressClipboardDeeplink(candidate.url);
    setCandidate(null);
  };

  useAppBanner(
    candidate
      ? {
          id: "clipboard-deeplink",
          tone: "accent",
          icon: <LinkIcon size={13} weight="bold" />,
          title: `Open ${candidate.label} from clipboard?`,
          actions: [{ label: "Open", variant: "primary", onClick: onOpen }],
          dismiss: { onDismiss },
        }
      : null,
    CLIPBOARD_PILL_OPTIONS,
  );

  return null;
}
