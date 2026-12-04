import React, { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import type { AiSettingsStatus, CloudAgentProvider } from "../../../../shared/types";
import { useAppStore } from "../../../state/appStore";
import { useTabCopyPin } from "../../../state/repositoryScope";
import { useDocumentVisible } from "../../../lib/useDocumentVisible";
import {
  ADE_BROWSER_VIEW_OCCLUSION_END_EVENT,
  ADE_BROWSER_VIEW_OCCLUSION_START_EVENT,
} from "../../../lib/workSidebarBrowserResize";
import { subscribeOpenCloudAgentsPanel } from "../../../lib/cloudAgentsEvents";
import { AI_STATUS_CACHE_INVALIDATED_EVENT, type AiStatusCacheInvalidatedEventDetail } from "../../../lib/aiDiscoveryCache";
import { cn } from "../../ui/cn";
import { CLOUD_PROVIDER_BRANDS, type CloudProviderBrand } from "./cloudAgentsModel";
import { createBackoffPoller } from "../../../lib/backoffPoller";

const CloudAgentsPanel = React.lazy(() => import("./CloudAgentsPanel").then((m) => ({ default: m.CloudAgentsPanel })));

// Keep the entry point on the same visibility cadence as Linear. The cloud
// integrations are connection-gated and should appear/disappear together
// while a provider key is being verified or a remote runtime reconnects.
const INITIAL_VISIBILITY_CHECK_DELAY_MS = 2_000;
// A backstop for a key added outside this window (the CLI, another device).
// A provider key saved in this window's Settings invalidates the AI status
// cache, which re-checks below, and window focus re-checks too, so the button
// does not ask the brain every 3 s while the provider is disconnected.
const VISIBILITY_RETRY_INTERVAL_MS = 60_000;
const REMOTE_VISIBILITY_RETRY_INTERVAL_MS = 15_000;
// While the provider stays disconnected the retry backs off toward this cap.
const DISCONNECTED_VISIBILITY_MAX_INTERVAL_MS = 300_000;
const VISIBILITY_CONNECTED_CACHE_TTL_MS = 60_000;
const VISIBILITY_DISCONNECTED_CACHE_TTL_MS = 1_500;
const HEADER_STATUS_MENU_ROW_CLASS =
  "flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left text-[11px] font-medium text-muted-fg/80 transition-colors duration-150 hover:bg-fg/[0.06] hover:text-fg/90";

type VisibilityCacheEntry = {
  reader: unknown;
  value: boolean;
  checkedAtMs: number;
  inFlight: Promise<boolean> | null;
};

/** Keyed by provider and project binding. */
const visibilityCache = new Map<string, VisibilityCacheEntry>();

/**
 * The entry point only exists while the provider is connected. Reads the
 * provider status through the cached reader so opening Work never pays an
 * extra `ai.getStatus` in its startup window.
 */
function readVisibilityCached(
  args: {
    brand: CloudProviderBrand;
    cacheKey: string | null | undefined;
    reader: (() => Promise<AiSettingsStatus>) | undefined;
    force?: boolean;
  },
): Promise<boolean> {
  const { brand, cacheKey, reader, force = false } = args;
  if (!cacheKey || !reader) return Promise.resolve(false);
  const key = `${brand.provider}\u0000${cacheKey}`;
  const now = Date.now();
  const existing = visibilityCache.get(key);
  const entry = existing && existing.reader === reader
    ? existing
    : { reader, value: false, checkedAtMs: 0, inFlight: null };
  visibilityCache.set(key, entry);
  if (entry.inFlight) {
    if (!force) return entry.inFlight;
    // A forced read follows a change (a key saved, a project switched); the
    // read in flight may have started before it, so read again once it settles.
    return entry.inFlight.then(() => readVisibilityCached(args));
  }
  const ttl = entry.value ? VISIBILITY_CONNECTED_CACHE_TTL_MS : VISIBILITY_DISCONNECTED_CACHE_TTL_MS;
  if (!force && now - entry.checkedAtMs < ttl) return Promise.resolve(entry.value);

  entry.inFlight = Promise.resolve()
    .then(() => reader())
    .then((status) => {
      const nextValue = brand.isConnected(status);
      entry.value = nextValue;
      entry.checkedAtMs = Date.now();
      return nextValue;
    })
    .catch(() => {
      entry.value = false;
      entry.checkedAtMs = Date.now();
      return false;
    })
    .finally(() => {
      entry.inFlight = null;
    });
  return entry.inFlight;
}

/** The top-bar entry point to one provider's cloud agents panel. */
export function CloudAgentsQuickViewButton({
  provider,
  variant = "icon",
  onMenuActivate,
  showTrigger = true,
}: {
  provider: CloudAgentProvider;
  variant?: "icon" | "menu-row";
  onMenuActivate?: () => void;
  /** False hides the button (and its panel) while staying mounted. */
  showTrigger?: boolean;
}) {
  const brand = CLOUD_PROVIDER_BRANDS[provider];
  const project = useAppStore((s) => s.project);
  const projectBinding = useAppStore((s) => s.projectBinding);
  const activeProjectRoot =
    projectBinding?.kind === "remote" ? projectBinding.rootPath : project?.rootPath;
  // Remote hosts can expose the same project root path. The binding key is the
  // host identity, so a disconnected result from one machine must never hide a
  // connected entry on another machine.
  const activeProjectVisibilityKey = projectBinding?.key ?? activeProjectRoot;
  const projectName = project?.displayName ?? null;

  const [visible, setVisible] = useState(false);
  const [open, setOpen] = useState(false);
  const [unreadFinished, setUnreadFinished] = useState(0);
  const openRef = useRef(open);
  openRef.current = open;

  // The provider sign-in that matters is the one on the tab copy's machine,
  // where the panel lists and launches agents.
  const tabCopyPin = useTabCopyPin();
  const readStatus = useCallback(
    () => (tabCopyPin ? window.ade.ai.getStatus(undefined, tabCopyPin) : Promise.reject(new Error("No computer with this project is online."))),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [tabCopyPin?.key],
  );

  const loadVisibility = useCallback(
    (force = false) => readVisibilityCached({
      brand,
      cacheKey: activeProjectVisibilityKey,
      reader: typeof window !== "undefined" && typeof window.ade?.ai?.getStatus === "function" && tabCopyPin
        ? readStatus
        : undefined,
      force,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [activeProjectVisibilityKey, brand, readStatus, tabCopyPin?.key],
  );

  const shouldAutoCheckVisibility = Boolean(activeProjectRoot);
  const visibilityRetryIntervalMs = projectBinding?.kind === "remote"
    ? REMOTE_VISIBILITY_RETRY_INTERVAL_MS
    : VISIBILITY_RETRY_INTERVAL_MS;

  // Delayed, cached, bridge-triggered — never in the Work startup IPC window.
  useEffect(() => {
    setVisible(false);
    setOpen(false);
    setUnreadFinished(0);
    if (!shouldAutoCheckVisibility) return undefined;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void loadVisibility().then((next) => {
        if (!cancelled) setVisible(next);
      });
    }, INITIAL_VISIBILITY_CHECK_DELAY_MS);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [activeProjectVisibilityKey, activeProjectRoot, loadVisibility, shouldAutoCheckVisibility]);

  useEffect(() => {
    if (!shouldAutoCheckVisibility || visible) return undefined;
    let cancelled = false;
    let timer: number | null = null;
    // Queue the same delayed re-check on bridge-ready rather than firing an
    // immediate forced `ai.getStatus` — this must never land in the Work
    // startup IPC window. The timer is cancelled with the effect so a project
    // switch cannot let a stale probe resolve.
    const queue = () => {
      if (timer != null) return;
      timer = window.setTimeout(() => {
        timer = null;
        if (cancelled) return;
        void loadVisibility(true).then((next) => {
          if (!cancelled) setVisible(next);
        });
      }, INITIAL_VISIBILITY_CHECK_DELAY_MS);
    };
    if ((window as { __adeRuntimeBridge?: unknown }).__adeRuntimeBridge) queue();
    window.addEventListener("ade:runtime-bridge-ready", queue);
    return () => {
      cancelled = true;
      if (timer != null) window.clearTimeout(timer);
      window.removeEventListener("ade:runtime-bridge-ready", queue);
    };
  }, [activeProjectVisibilityKey, activeProjectRoot, visible, loadVisibility, shouldAutoCheckVisibility]);

  useEffect(() => {
    if (!shouldAutoCheckVisibility || !activeProjectRoot) return undefined;
    let cancelled = false;
    const refresh = () => {
      void loadVisibility(true).then((next) => {
        if (!cancelled) setVisible(next);
      });
    };
    // Settings saves and clears provider keys with an all-projects
    // invalidation; a project switch's own invalidation is already covered
    // by the switch re-check above.
    const refreshOnKeyChange = (event: Event) => {
      if ((event as CustomEvent<AiStatusCacheInvalidatedEventDetail>).detail?.allProjects) refresh();
    };
    window.addEventListener("focus", refresh);
    window.addEventListener(AI_STATUS_CACHE_INVALIDATED_EVENT, refreshOnKeyChange);
    return () => {
      cancelled = true;
      window.removeEventListener("focus", refresh);
      window.removeEventListener(AI_STATUS_CACHE_INVALIDATED_EVENT, refreshOnKeyChange);
    };
  }, [activeProjectVisibilityKey, activeProjectRoot, loadVisibility, shouldAutoCheckVisibility]);

  // Keep polling while connected too — at the cache's connected TTL, so a
  // credential removed in this same window hides the button within a minute
  // instead of surviving until the next focus event or remount.
  const documentVisible = useDocumentVisible();
  const pollSurfacePausedRef = useRef(false);
  useEffect(() => {
    if (!shouldAutoCheckVisibility || !activeProjectRoot || !visible) {
      pollSurfacePausedRef.current = false;
      return undefined;
    }
    if (!documentVisible || !showTrigger) {
      pollSurfacePausedRef.current = true;
      return undefined;
    }
    let cancelled = false;
    if (pollSurfacePausedRef.current) {
      pollSurfacePausedRef.current = false;
      void loadVisibility(true).then((next) => {
        if (!cancelled) setVisible(next);
      });
    }
    const interval = window.setInterval(() => {
      void loadVisibility().then((next) => {
        if (!cancelled) setVisible(next);
      });
    }, VISIBILITY_CONNECTED_CACHE_TTL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
  }, [activeProjectVisibilityKey, activeProjectRoot, documentVisible, loadVisibility, shouldAutoCheckVisibility, showTrigger, visible]);

  // Disconnected retry: backs off while the provider stays unconnected, pauses
  // while the page is hidden, and reads at once when it becomes visible.
  useEffect(() => {
    if (!shouldAutoCheckVisibility || !activeProjectRoot || visible) return undefined;
    // A read still in flight when the project changes answers for the old one.
    let stopped = false;
    const poller = createBackoffPoller({
      baseMs: visibilityRetryIntervalMs,
      maxMs: DISCONNECTED_VISIBILITY_MAX_INTERVAL_MS,
      isActive: () => true,
      read: () => loadVisibility().then((next) => {
        if (!stopped) setVisible(next);
        return false;
      }),
    });
    poller.start();
    return () => {
      stopped = true;
      poller.stop();
    };
  }, [activeProjectVisibilityKey, activeProjectRoot, loadVisibility, shouldAutoCheckVisibility, visibilityRetryIntervalMs, visible]);

  // Push-driven finish badge where the provider has one. No polling: the
  // event lights the pill while the panel is closed.
  useEffect(() => {
    if (!visible || !brand.subscribeFinished) return undefined;
    const unsubscribe = brand.subscribeFinished(() => {
      if (openRef.current) return;
      setUnreadFinished((current) => Math.min(current + 1, 99));
    });
    return unsubscribe ?? undefined;
  }, [brand, visible]);

  useEffect(() => {
    if (open) setUnreadFinished(0);
  }, [open]);

  useEffect(() => {
    if (!visible) return undefined;
    return subscribeOpenCloudAgentsPanel(provider, () => setOpen(true));
  }, [provider, visible]);

  useEffect(() => {
    if (!open || typeof window === "undefined") return undefined;
    window.dispatchEvent(new Event(ADE_BROWSER_VIEW_OCCLUSION_START_EVENT));
    return () => {
      window.dispatchEvent(new Event(ADE_BROWSER_VIEW_OCCLUSION_END_EVENT));
    };
  }, [open]);

  // Leaving the project surface closes the fleet modal rather than parking it
  // to reappear on return.
  useEffect(() => {
    if (!showTrigger) setOpen(false);
  }, [showTrigger]);

  if (!visible || !showTrigger) return null;

  const handleToggle = () => {
    setOpen((current) => !current);
    onMenuActivate?.();
  };

  const mark = variant === "menu-row" ? brand.menuMark : brand.barMark;
  const MarkIcon = mark.Icon;

  return (
    <>
      <button
        type="button"
        role={variant === "menu-row" ? "menuitem" : undefined}
        aria-label={`${brand.name} fleet`}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={brand.quickViewTitle}
        data-cloud-agents-button={provider}
        data-state={open ? "open" : undefined}
        className={cn(
          variant === "menu-row"
            ? HEADER_STATUS_MENU_ROW_CLASS
            : "ade-shell-control relative inline-flex h-[20px] w-[20px] items-center justify-center transition-[background-color,color,border-color,box-shadow] duration-150",
          open && "text-accent",
        )}
        style={{ WebkitAppRegion: "no-drag" } as React.CSSProperties}
        onClick={handleToggle}
      >
        <MarkIcon size={mark.size} className={variant === "icon" ? brand.barMark.className : undefined} />
        {variant !== "icon" ? <span className="ade-tab-label min-w-0 flex-1 truncate">{brand.name}</span> : null}
        {unreadFinished > 0 ? (
          <span className="absolute -right-1 -top-1 grid h-[13px] min-w-[13px] place-items-center rounded-full border border-black/30 bg-accent px-[3px] font-mono text-[8px] font-bold leading-none text-accent-fg">
            {unreadFinished > 9 ? "9+" : unreadFinished}
          </span>
        ) : null}
      </button>
      {open ? createPortal(
        <React.Suspense fallback={null}>
          <CloudAgentsPanel
            provider={provider}
            projectName={projectName}
            onClose={() => setOpen(false)}
          />
        </React.Suspense>,
        document.body,
      ) : null}
    </>
  );
}
