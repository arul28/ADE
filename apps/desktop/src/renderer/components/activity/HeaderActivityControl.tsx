import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowClockwise,
  ArrowRight,
  BellRinging,
  BellSimpleSlash,
  CaretDown,
  WifiHigh,
  WifiSlash,
  X,
} from "@phosphor-icons/react";

import {
  attentionDestinationDeepLink,
  type AttentionItem,
} from "../../../shared/types";
import { useAccountStatus } from "../../lib/account";
import { ipcErrorMessage, relativeWhen } from "../../lib/format";
import { openAdeDeeplink } from "../../lib/openExternal";
import {
  ADE_BROWSER_VIEW_OCCLUSION_END_EVENT,
  ADE_BROWSER_VIEW_OCCLUSION_START_EVENT,
} from "../../lib/workSidebarBrowserResize";
import {
  acknowledgeActivityItem,
  acknowledgeActivityItems,
  activityStore,
  selectActivityHideDetails,
  useActivityStore,
} from "../../state/activityStore";
import { cn } from "../ui/cn";
import { HeaderSheet } from "../app/HeaderSheet";
import { Banner } from "../ui/notice/Banner";
const ActivityPanel = React.lazy(() => import("./ActivityPanel").then((m) => ({ default: m.ActivityPanel })));
const ActivitySettingsPopover = React.lazy(() => import("./ActivitySettingsPopover").then((m) => ({ default: m.ActivitySettingsPopover })));
import {
  activityFooterLine,
  activityTriggerLabel,
  summarizeActivity,
  type ActivityOfflineMachine,
} from "./activityPriority";
import { refreshActivitySnapshot } from "./useActivitySync";
import { cloudComputerMovedTo, isDeletedCloudComputer, useDeletedCloudComputers } from "./useDeletedCloudComputers";
import { sameMachineKey } from "../../../shared/machineAddress";
import "./HeaderActivityControl.css";
import { BRAND } from "../../../shared/brand";

const RELATIVE_TIME_TICK_MS = 30_000;
const IDLE_TICK_MS = 120_000;

/** The sentence an open failed with, without the IPC wrapper ("Error invoking remote method …"). */
function navigationErrorMessage(error: unknown): string {
  return ipcErrorMessage(error).trim() || `${BRAND.NAME} couldn’t open the exact machine and project for this item.`;
}

/**
 * Which machines the last-known-state note is about, on demand. The note itself
 * is the honest headline — some of what you are reading is remembered, not
 * observed — but "which machines, and how long ago" is a follow-up question,
 * and answering it unprompted would spend four lines of a dropdown on a state
 * that is usually momentary.
 */
function ActivityOfflineDisclosure({
  machines,
  itemCount,
}: {
  machines: readonly ActivityOfflineMachine[];
  itemCount: number;
}) {
  const [open, setOpen] = useState(false);
  // A deleted ADE Cloud computer's rows are not last-known state: it is gone, and its chats are saved.
  const deletedComputers = useDeletedCloudComputers(machines.map((machine) => machine.accountMachineKey));
  const deletedItemCount = machines
    .filter((machine) => isDeletedCloudComputer(deletedComputers, machine.accountMachineKey))
    .reduce((sum, machine) => sum + machine.itemCount, 0);
  const offlineItemCount = Math.max(0, itemCount - deletedItemCount);
  return (
    <div className="activity-hdr-note activity-hdr-offline">
      <WifiSlash size={12} />
      <div className="activity-hdr-offline-body">
        <div className="activity-hdr-offline-head">
          <span>
            {offlineItemCount > 0
              ? `${offlineItemCount} item${offlineItemCount === 1 ? " is" : "s are"} last-known state from an offline machine.`
              : null}
            {offlineItemCount > 0 && deletedItemCount > 0 ? " " : null}
            {deletedItemCount > 0
              ? `${deletedItemCount} item${deletedItemCount === 1 ? " is" : "s are"} from a deleted ${BRAND.CLOUD_NAME} computer; the chats are saved.`
              : null}
          </span>
          <button
            type="button"
            className="activity-hdr-offline-toggle"
            aria-expanded={open}
            aria-controls="activity-hdr-offline-list"
            onClick={() => setOpen((value) => !value)}
          >
            {machines.length === 1 ? "1 machine" : `${machines.length} machines`}
            <CaretDown
              size={9}
              weight="bold"
              aria-hidden
              className={cn("activity-hdr-offline-caret", open && "is-open")}
            />
          </button>
        </div>
        <ul id="activity-hdr-offline-list" className="activity-hdr-offline-list" hidden={!open}>
          {machines.map((machine) => {
            const deleted = isDeletedCloudComputer(deletedComputers, machine.accountMachineKey);
            const movedTo = deleted ? cloudComputerMovedTo(machine.accountMachineKey) : null;
            const movedToName = movedTo ? machines.find((other) => sameMachineKey(other.accountMachineKey, movedTo))?.name ?? null : null;
            return (
              <li key={machine.machineKey}>
                <span className="truncate">{deleted ? BRAND.CLOUD_NAME : machine.name}</span>
                <span>
                  {movedTo
                    ? `replaced by ${movedToName ?? "a new computer"}, chats moved`
                    : deleted
                    ? "computer deleted, chats saved"
                    : machine.lastSeenAt
                      ? `last seen ${relativeWhen(machine.lastSeenAt)}`
                      : "never seen"}
                </span>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}

/**
 * Account-wide Activity in the global header: the compact size of the Activity
 * panel, one glance away from every tab and every project. The same panel,
 * wider and with filters, multi-select and the detail sheet, is the "Open all"
 * view (`ActivityPane`).
 */
export function HeaderActivityControl({
  onOpenPane,
}: {
  /** Opens the full Activity surface — the shell owns how. */
  onOpenPane: () => void;
}) {
  const itemsById = useActivityStore((state) => state.itemsById);
  const syncStatus = useActivityStore((state) => state.syncStatus);
  const syncError = useActivityStore((state) => state.syncError);
  const generatedAt = useActivityStore((state) => state.generatedAt);
  const availability = useActivityStore((state) => state.availability);
  const hideDetails = useActivityStore(selectActivityHideDetails);
  const { status: accountStatus, loading: accountLoading } = useAccountStatus();
  const signedIn = accountStatus.signedIn;

  const [open, setOpen] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [navigationError, setNavigationError] = useState<string | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);

  const summary = useMemo(() => summarizeActivity(itemsById, now), [itemsById, now]);
  const items = useMemo(() => Object.values(itemsById), [itemsById]);

  const close = useCallback(() => {
    setOpen(false);
    triggerRef.current?.focus();
  }, []);

  const openPopover = useCallback(() => {
    setOpen(true);
    // Event name, properties and dedupe key are deliberately unchanged through
    // the Attention → Activity rename: forking them would fork the PostHog
    // series and lose every comparison against the surface this replaces.
    void window.ade?.analytics?.capture({
      event: "ade_feature_used",
      properties: {
        feature: "attention",
        action: "header_opened",
        outcome: "opened",
        source: "renderer_route",
      },
      dedupeKey: "attention_header_opened",
      minimumIntervalMs: 60 * 60_000,
    }).catch(() => undefined);
  }, []);

  // An expired item must stop being counted even if nobody opens the popover,
  // so the clock keeps moving while closed — just far more slowly, and never
  // while the window is hidden.
  useEffect(() => {
    setNow(Date.now());
    const period = open ? RELATIVE_TIME_TICK_MS : IDLE_TICK_MS;
    const timer = window.setInterval(() => {
      if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
      setNow(Date.now());
    }, period);
    return () => window.clearInterval(timer);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    setNavigationError(null);
    void refreshActivitySnapshot();
  }, [open]);

  useEffect(() => {
    activityStore.getState().setHeaderSurfaceVisible(open);
    return () => {
      activityStore.getState().setHeaderSurfaceVisible(false);
    };
  }, [open]);

  // An embedded BrowserView paints above the DOM, so tell it to step aside for
  // as long as this popover is up.
  useEffect(() => {
    if (!open || typeof window === "undefined") return;
    window.dispatchEvent(new Event(ADE_BROWSER_VIEW_OCCLUSION_START_EVENT));
    return () => {
      window.dispatchEvent(new Event(ADE_BROWSER_VIEW_OCCLUSION_END_EVENT));
    };
  }, [open]);

  const openItem = useCallback(async (item: AttentionItem) => {
    setNavigationError(null);
    try {
      const bridge = typeof window !== "undefined" ? window.ade?.attention : null;
      if (bridge?.openItem) await bridge.openItem(item);
      else openAdeDeeplink(attentionDestinationDeepLink(item.destination, item));
    } catch (error) {
      setNavigationError(navigationErrorMessage(error));
      return;
    }
    // Only a destination that actually resolved earns the item leaving unseen.
    await acknowledgeActivityItem(item.id, "seen").catch(() => {});
    setOpen(false);
  }, []);

  const dismissItem = useCallback((item: AttentionItem) => {
    setNavigationError(null);
    void acknowledgeActivityItem(item.id, "dismiss").catch((error: unknown) => {
      setNavigationError(
        error instanceof Error && error.message.trim()
          ? error.message.trim()
          : `${BRAND.NAME} couldn’t dismiss that item.`,
      );
    });
  }, []);

  const clearInbox = useCallback((rows: readonly AttentionItem[]) => {
    if (rows.length === 0) return;
    setNavigationError(null);
    void acknowledgeActivityItems(rows.map((item) => item.id), "dismiss")
      .then((outcome) => {
        const missed = outcome.stale.length + outcome.unreached.length;
        if (missed > 0) {
          setNavigationError(
            `${missed} of ${rows.length} notifications didn’t clear. Open all to see them.`,
          );
        }
      })
      .catch(() => {
        setNavigationError(`${BRAND.NAME} couldn’t clear the inbox. Refresh Activity, then try again.`);
      });
  }, []);

  const openPane = useCallback(() => {
    setOpen(false);
    onOpenPane();
  }, [onOpenPane]);

  const onPanelKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      // The settings popover is a dialog of its own inside this one. While
      // focus is in it, its keys are its business — otherwise Escape would
      // close both at once and an arrow key would yank focus out to a row.
      if ((event.target as HTMLElement | null)?.closest?.(".activity-settings-popover")) {
        event.stopPropagation();
        return;
      }
      const delta = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
      const rows = Array.from(
        event.currentTarget.querySelectorAll<HTMLButtonElement>("[data-activity-row]"),
      );
      if (delta !== 0 && rows.length > 0) {
        event.preventDefault();
        const current = rows.indexOf(document.activeElement as HTMLButtonElement);
        const next = current < 0
          ? (delta > 0 ? 0 : rows.length - 1)
          : (current + delta + rows.length) % rows.length;
        rows[next]?.focus();
        return;
      }
      if ((event.key === "Home" || event.key === "End") && rows.length > 0) {
        event.preventDefault();
        (event.key === "Home" ? rows[0] : rows[rows.length - 1])?.focus();
        return;
      }
    },
    [],
  );

  // A signed-out window has no account stream, so it must not keep advertising
  // counts left over from whoever was signed in a moment ago.
  const signedOut = availability?.state === "signed_out"
    || (!signedIn && !accountLoading);
  const degraded = availability != null
    && availability.state !== "ready"
    && availability.state !== "signed_out";
  const signedOutEmpty = signedOut && summary.trackedCount === 0;
  const badgeCount = summary.needsYouCount;
  const hasLiveOnly = badgeCount === 0 && summary.workingCount > 0;
  const baseLabel = activityTriggerLabel(summary).replace(/^Activity · /, "");
  const triggerLabel = signedOut
    ? signedOutEmpty
      ? "Activity · sign in to sync across machines"
      : `Activity · this machine only · ${baseLabel} · sign in to sync`
    : degraded
      ? `Activity · ${availability.title} · ${baseLabel}`
      : activityTriggerLabel(summary);
  const state = signedOutEmpty
    ? "signed-out"
    : degraded
      ? "degraded"
      : badgeCount > 0
        ? "waiting"
        : hasLiveOnly
          ? "live"
          : "clear";

  const freshness = degraded
    ? {
        tone: "error" as const,
        label: availability.title,
        retry: availability.recovery === "retry",
      }
    : syncStatus === "error"
      ? { tone: "error" as const, label: "Sync failed", retry: true }
      : syncStatus === "syncing"
        ? { tone: "syncing" as const, label: "Syncing", retry: false }
        : generatedAt
          ? { tone: "ready" as const, label: `Synced ${relativeWhen(generatedAt)}`, retry: false }
          : null;

  const footerLine = activityFooterLine(summary);

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={cn(
          "ade-shell-control activity-hdr-trigger inline-flex shrink-0 items-center gap-1.5 rounded-md px-1.5 py-1",
          `activity-tone-${summary.tone}`,
        )}
        data-variant="ghost"
        data-state={state}
        data-testid="header-activity-trigger"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={triggerLabel}
        title={triggerLabel}
        style={{ WebkitAppRegion: "no-drag" } as React.CSSProperties}
        onClick={() => {
          if (open) setOpen(false);
          else openPopover();
        }}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" && !open) {
            event.preventDefault();
            openPopover();
          }
        }}
      >
        {state === "signed-out" ? (
          <BellSimpleSlash size={14} weight="regular" className="shrink-0 opacity-70" />
        ) : (
          <BellRinging
            size={14}
            weight={badgeCount > 0 ? "fill" : "regular"}
            className="activity-hdr-trigger-icon shrink-0"
          />
        )}
        {badgeCount > 0 ? (
          <span className="activity-hdr-trigger-count">{Math.min(99, badgeCount)}</span>
        ) : hasLiveOnly ? (
          <span className="activity-hdr-trigger-live" aria-hidden />
        ) : null}
      </button>

      <HeaderSheet
        open={open}
        panelRef={panelRef}
        title="Activity"
        bare
        width="w-[min(440px,calc(100vw_/_var(--ade-web-zoom-factor,1)_-_24px))]"
        panelStyle={{
          right: 12,
          top: 40,
          width: "min(440px, calc(100vw - 24px))",
          maxHeight: "min(600px, calc(100vh - 72px))",
          WebkitAppRegion: "no-drag",
        } as React.CSSProperties}
        surfaceClassName="activity-hdr-panel"
        onClose={close}
        onKeyDown={onPanelKeyDown}
      >
        <header className="activity-hdr-panel-head">
          {/* No sub-caption. The line that used to sit here only ever
              restated the surface's own name ("Account Activity is
              live"), and a header that describes itself is a header
              that has nothing to say. */}
          <h2 id="activity-hdr-title">Activity</h2>
          {freshness ? (
            freshness.tone === "error" && freshness.retry ? (
              <button
                type="button"
                className="activity-hdr-freshness is-error"
                onClick={() => void refreshActivitySnapshot()}
                title={availability?.message ?? syncError ?? "Retry Activity sync"}
              >
                <WifiSlash size={11} />
                {freshness.label} · Retry
              </button>
            ) : (
              <span className="activity-hdr-freshness">
                {freshness.tone === "syncing" ? (
                  <ArrowClockwise size={11} className="activity-hdr-spin" />
                ) : (
                  <WifiHigh size={11} />
                )}
                {freshness.label}
              </span>
            )
          ) : null}
          {open ? (
            <React.Suspense fallback={null}>
              <ActivitySettingsPopover />
            </React.Suspense>
          ) : null}
          <button
            type="button"
            className="activity-hdr-icon-button"
            onClick={close}
            title="Close"
            aria-label="Close Activity"
          >
            <X size={13} />
          </button>
        </header>

        {navigationError ? (
          <Banner
            model={{ id: "activity-header-navigation-error", tone: "error", title: navigationError }}
            layout="inline"
            style={{ margin: "8px 12px" }}
          />
        ) : null}

        {degraded ? (
          <Banner
            model={{ id: "activity-header-degraded", tone: "warning", title: availability.message }}
            layout="inline"
            style={{ margin: "0 12px 8px" }}
          />
        ) : null}

        {signedOut && !signedOutEmpty ? (
          <Banner
            model={{
              id: "activity-header-signed-out",
              tone: "neutral",
              title: availability?.message
                ?? `Showing work from this machine. Sign in to combine every ${BRAND.NAME} machine.`,
            }}
            layout="inline"
            style={{ margin: "0 12px 8px" }}
          />
        ) : null}

        {summary.staleMachineCount > 0 && summary.offlineMachines.length > 0 ? (
          <ActivityOfflineDisclosure
            machines={summary.offlineMachines}
            itemCount={summary.staleMachineCount}
          />
        ) : null}

        {signedOutEmpty ? (
          <div className="activity-hdr-empty">
            <BellSimpleSlash size={22} weight="duotone" />
            <strong>Signed out</strong>
            <p>
              Sign in to {BRAND.NAME} to follow agents and pull requests across every
              machine on your account.
            </p>
          </div>
        ) : open ? (
          <React.Suspense fallback={null}>
            <ActivityPanel
              size="compact"
              items={items}
              now={now}
              hideDetails={hideDetails}
              loading={items.length === 0 && !generatedAt && syncStatus !== "error"}
              onOpenItem={(item) => void openItem(item)}
              onDismissItem={dismissItem}
              onClearInbox={clearInbox}
              onOpenPane={openPane}
            />
          </React.Suspense>
        ) : null}

        <footer className="activity-hdr-panel-foot">
          <span>{footerLine}</span>
          <button type="button" className="activity-hdr-open-all" onClick={openPane} disabled={items.length === 0} title={items.length === 0 ? "Nothing to open yet" : undefined}>
            Open all
            <ArrowRight size={12} weight="bold" />
          </button>
        </footer>
      </HeaderSheet>
    </>
  );
}
