/**
 * Live Limits — the provider bento deck inside the top-bar usage popover.
 *
 * Each connected provider renders as a compact, brand-tinted instrument tile in
 * a 2-column grid: logo, quick actions (header visibility, settings cog, real
 * limits link), bold tabular headroom paired with a brand-colored radial ring,
 * and a single high-signal footer line. Clicking any tile opens an inline
 * full-width inspector tray right below its row with every account, window bar,
 * hover breakdown, and banked reset credit.
 */
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { ArrowClockwise, ArrowSquareOut, CaretDown, Eye, EyeSlash, Gauge, GearSix } from "@phosphor-icons/react";
import type {
  AiProviderConnectionStatus,
  AiProviderConnections,
  ExtraUsage,
  UsageProvider,
  UsageProviderStatus,
  UsageSnapshot,
  UsageWindow,
} from "../../../shared/types";
import { USAGE_READ_ELSEWHERE, usageProviderAccountUrl } from "../../../shared/types";
import { BRAND } from "../../../shared/brand";
import { formatCost } from "../../lib/format";
import { navigateToAppTarget, openExternalUrl } from "../../lib/openExternal";
import { usePrefersReducedMotion } from "../../hooks/usePrefersReducedMotion";
import { type ThemeId, useAppStore } from "../../state/appStore";
import { cn } from "../ui/cn";
import { Banner } from "../ui/notice";
import { providerColor } from "./providerColors";
import { ProviderMark, UsageAccountRow } from "./UsageAccountRow";
import {
  USAGE_BAR_TRACK_CLASS,
  USAGE_CARD_CLASS,
  USAGE_NUMERIC_CLASS,
  USAGE_TEXT,
  usageLeftLevel,
  usageLeftLevelColor,
  usagePressureColor,
} from "./usageDesign";
import { formatCountdown, formatUpdatedAge, paceVisual } from "./usageWindowFormat";
import { resetGroupsOf } from "./UsageResetCredits";
import { useUsageMachineName } from "./usageMachineNames";
import "./usageSurfaces.css";
import {
  type AccountLimitRow,
  type LimitCard,
  type UsageAccountView,
  buildAccountRows,
  buildLimitCards,
  orderLimitCards,
  poolAccounts,
  quotaPopoverProviders,
} from "./usageLimitModel";
import type { UsageRefreshOutcome, UsageSnapshotSource } from "./useUsageSnapshot";
import { setUsageProviderVisible, useUsageHeaderPreferences } from "./usageHeaderPreferences";
import { humanizeProvider } from "./usageProviderNames";

function openProviderSettings(provider: UsageProvider, onNavigate?: () => void): void {
  onNavigate?.();
  navigateToAppTarget({
    kind: "settings",
    entryId: `agents.provider.${provider}`,
    tab: "agents",
    anchor: `ai-provider-${provider}`,
  });
}

function providerConnection(
  connections: AiProviderConnections | null,
  provider: UsageProvider,
): AiProviderConnectionStatus | null {
  if (!connections || provider === "opencode") return null;
  return connections[provider] ?? null;
}

function providerSourceLabel(status: UsageProviderStatus | null): string {
  if (status?.source === "oauth") return "OAuth";
  if (status?.source === "http") return "HTTP";
  if (status?.source === "cli") return "CLI";
  return "Waiting";
}

/** "OAuth · 2m ago" — where the reading came from and how old it is. Tooltip only. */
function providerSourceLine(status: UsageProviderStatus | null, nowMs: number): string {
  return `${providerSourceLabel(status)} · ${formatUpdatedAge(status?.updatedAt ?? status?.lastSuccessAt, nowMs)}`;
}

/** A reading older than this says its age beside the provider's name. */
const STALE_READING_MS = 10 * 60_000;

function providerFreshness(
  status: UsageProviderStatus | null,
  accounts: readonly UsageAccountView[],
  provider: UsageProvider,
  nowMs: number,
): string | null {
  let at = Date.parse(status?.updatedAt ?? status?.lastSuccessAt ?? "");
  for (const account of accounts) {
    if (account.provider !== provider) continue;
    for (const machine of account.machines) {
      const checkedAt = Date.parse(machine.checkedAt ?? "");
      if (Number.isFinite(checkedAt) && !(checkedAt <= at)) at = checkedAt;
    }
  }
  if (!Number.isFinite(at) || nowMs - at < STALE_READING_MS) return null;
  return `Updated ${formatUpdatedAge(new Date(at).toISOString(), nowMs)}`;
}

function retryBlockedForMs(status: UsageProviderStatus, nowMs: number): number {
  if (status.errorKind !== "rate_limited") return 0;
  if (!status.nextRetryAt) return 0;
  const at = Date.parse(status.nextRetryAt);
  if (!Number.isFinite(at)) return 0;
  return Math.max(0, at - nowMs);
}

function formatWaitShort(ms: number): string {
  const minutes = Math.ceil(ms / 60_000);
  if (minutes <= 1) return "under a minute";
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.ceil(minutes / 60);
  return `${hours}h`;
}

function ProviderStatusNotice({
  status,
  hasReadings,
  nowMs,
  onRetry,
  onReconnect,
  onDismiss,
}: {
  status: UsageProviderStatus;
  hasReadings: boolean;
  nowMs: number;
  onRetry: () => Promise<UsageRefreshOutcome>;
  onReconnect: () => void;
  onDismiss: () => void;
}) {
  const [phase, setPhase] = useState<"idle" | "pending" | "failed" | "succeeded">("idle");
  const [failureDetail, setFailureDetail] = useState<string | null>(null);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (phase !== "failed" && phase !== "succeeded") return;
    const timer = window.setTimeout(() => {
      if (mountedRef.current) setPhase("idle");
    }, 6_000);
    return () => window.clearTimeout(timer);
  }, [phase]);

  const unauthed = status.state === "unauthed";
  const blockedForMs = retryBlockedForMs(status, nowMs);
  const blocked = !unauthed && blockedForMs > 0;

  const message = status.message
    ?? (unauthed
      ? "Sign-in needed to read this provider's limits."
      : "Couldn't refresh this provider.");

  const handleRetry = useCallback(async () => {
    setPhase("pending");
    setFailureDetail(null);
    const outcome = await onRetry();
    if (!mountedRef.current) return;
    if (outcome.ok) {
      setPhase("succeeded");
    } else {
      setFailureDetail(outcome.error);
      setPhase("failed");
    }
  }, [onRetry]);

  const actionLabel = unauthed
    ? "Reconnect"
    : phase === "pending"
      ? "Retrying"
      : "Retry";

  const failureLine = !unauthed && !blocked && phase === "failed"
    ? (failureDetail && failureDetail !== message
      ? `Still failing: ${failureDetail}`
      : "Tried again just now — still failing.")
    : undefined;

  const outcomeLine = blocked ? (
    <span style={{ fontSize: 11.5, lineHeight: 1.45, color: "var(--color-muted-fg)" }}>
      Retries again in {formatWaitShort(blockedForMs)}.
    </span>
  ) : phase === "succeeded" ? (
    <span style={{ fontSize: 11.5, lineHeight: 1.45, color: "var(--color-muted-fg)" }}>Refreshed.</span>
  ) : undefined;

  return (
    <Banner
      layout="inline"
      model={{
        id: `usage-provider-status:${status.state}`,
        tone: "warning",
        title: message,
        detail: hasReadings ? (
          <>
            Figures below are the last good reading, from{" "}
            {formatUpdatedAge(status.lastSuccessAt ?? status.updatedAt, nowMs)}.
          </>
        ) : undefined,
        actions: [
          unauthed
            ? {
                label: actionLabel,
                icon: <GearSix size={11} />,
                onClick: onReconnect,
              }
            : {
                label: actionLabel,
                icon: <ArrowClockwise size={11} />,
                onClick: () => void handleRetry(),
                busy: phase === "pending",
                disabled: blocked,
                title: blocked ? "Rate-limited — the next attempt runs on its own" : undefined,
              },
        ],
        dismiss: { onDismiss, title: "Dismiss until you open usage again", label: "Dismiss this warning" },
        extra: outcomeLine,
        error: failureLine,
      }}
    />
  );
}

/** A quiet inline notice with an optional action, on theme tokens. */
function NoticeRow({
  message,
  actionLabel,
  onAction,
}: {
  message: string;
  actionLabel?: string;
  onAction?: () => void;
}) {
  return (
    <Banner
      layout="inline"
      model={{
        id: `usage-notice:${message}`,
        tone: "neutral",
        title: message,
        actions: actionLabel && onAction
          ? [{ label: actionLabel, onClick: onAction }]
          : undefined,
      }}
    />
  );
}

// ── tile ring ────────────────────────────────────────────────────

const TILE_RING_SIZE = 38;
const TILE_RING_STROKE = 3.5;

function TileHeadroomRing({
  percentLeft,
  brandColor,
}: {
  percentLeft: number | null;
  brandColor: string;
}) {
  const level = percentLeft == null ? undefined : usageLeftLevel(percentLeft);
  const stroke = percentLeft == null
    ? "var(--kit-track)"
    : usageLeftLevelColor(level, brandColor);
  const clamped = percentLeft == null ? 0 : Math.max(0, Math.min(100, percentLeft));
  const c = TILE_RING_SIZE / 2;
  const r = (TILE_RING_SIZE - TILE_RING_STROKE) / 2;
  const circ = 2 * Math.PI * r;
  const dash = (clamped / 100) * circ;
  return (
    <svg
      className="usage-bento-ring"
      width={TILE_RING_SIZE}
      height={TILE_RING_SIZE}
      viewBox={`0 0 ${TILE_RING_SIZE} ${TILE_RING_SIZE}`}
      aria-hidden="true"
    >
      <circle
        cx={c}
        cy={c}
        r={r}
        fill="none"
        stroke="var(--kit-track)"
        strokeWidth={TILE_RING_STROKE}
      />
      {percentLeft != null && clamped > 0 ? (
        <circle
          cx={c}
          cy={c}
          r={r}
          fill="none"
          stroke={stroke}
          strokeWidth={TILE_RING_STROKE}
          strokeLinecap="round"
          strokeDasharray={`${dash} ${circ}`}
          transform={`rotate(-90 ${c} ${c})`}
        />
      ) : null}
    </svg>
  );
}

// ── band ─────────────────────────────────────────────────────────

/**
 * @param nowMs The popover's clock, which ticks only while it is open.
 * @param usage The popover's snapshot subscription.
 * @param onNavigate Called before navigating into Settings (closes the popover).
 */
export function UsageLimitsBand({
  nowMs,
  usage,
  onNavigate,
}: {
  nowMs: number;
  usage: UsageSnapshotSource;
  onNavigate?: () => void;
}) {
  const { snapshot, bridgeMissing, bindingRevision, refreshNow } = usage;
  const [providerConnections, setProviderConnections] = useState<AiProviderConnections | null>(null);
  const [expandedProvider, setExpandedProvider] = useState<UsageProvider | null>(null);
  const [dismissedStatuses, setDismissedStatuses] = useState<Partial<Record<UsageProvider, boolean>>>({});
  const theme = useAppStore((state) => state.theme);
  const reducedMotion = usePrefersReducedMotion();

  useEffect(() => {
    let cancelled = false;
    if (!window.ade?.ai?.getStatus) return;
    window.ade.ai
      .getStatus()
      .then((status) => {
        if (!cancelled) setProviderConnections(status.providerConnections ?? null);
      })
      .catch(() => {
        if (!cancelled) setProviderConnections(null);
      });
    return () => {
      cancelled = true;
    };
  }, [bindingRevision]);

  const visibleProviders = useMemo<UsageProvider[]>(() => quotaPopoverProviders({
    connections: providerConnections,
    windows: snapshot?.windows,
    statuses: snapshot?.providerStatus,
  }), [providerConnections, snapshot?.windows, snapshot?.providerStatus]);

  const elsewhereProviders = useMemo(
    () => (Object.keys(USAGE_READ_ELSEWHERE) as UsageProvider[])
      .filter((provider) => !visibleProviders.includes(provider)
        && providerConnection(providerConnections, provider)?.authAvailable === true),
    [providerConnections, visibleProviders],
  );

  const windowsByProvider = useMemo(() => {
    const grouped: Partial<Record<UsageProvider, UsageWindow[]>> = {};
    for (const provider of visibleProviders) {
      grouped[provider] = snapshot?.windows.filter((window) => window.provider === provider) ?? [];
    }
    return grouped;
  }, [snapshot?.windows, visibleProviders]);

  const extraUsage = useMemo(
    () => (snapshot?.extraUsage ?? []).filter((extra) => extra.provider !== "cursor"),
    [snapshot?.extraUsage],
  );

  const accounts = useMemo(() => poolAccounts(snapshot?.accounts), [snapshot?.accounts]);

  // Pair visible providers into 2-column rows so an expanded inspector tray
  // opens directly beneath the row of the clicked tile.
  const providerRows = useMemo(() => {
    const rows: UsageProvider[][] = [];
    for (let i = 0; i < visibleProviders.length; i += 2) {
      rows.push(visibleProviders.slice(i, i + 2));
    }
    return rows;
  }, [visibleProviders]);

  const dismissStatus = useCallback((provider: UsageProvider) => {
    setDismissedStatuses((prev) => ({ ...prev, [provider]: true }));
  }, []);

  if (bridgeMissing) {
    return (
      <div className={cn("rounded-lg px-3 py-6 text-center text-muted-fg", USAGE_TEXT.detail)}>
        Usage isn't available in this view.
      </div>
    );
  }

  const liveReadings = (window.ade?.usage as { liveReadings?: () => boolean } | undefined)?.liveReadings?.();
  if (liveReadings === false && !snapshot) {
    return (
      <section className="flex flex-col gap-3" data-usage-detail-host>
        <div className={cn(USAGE_CARD_CLASS, "px-3.5 py-3")} data-testid="usage-no-live-computer">
          <div className={cn(USAGE_TEXT.body, "font-semibold text-fg")}>Provider limits</div>
          <div className={cn(USAGE_TEXT.detail, "mt-1 max-w-[52ch] text-muted-fg")}>
            Claude, Codex and the other providers report their limits through one of your computers. They show here while one is on.
          </div>
        </div>
      </section>
    );
  }

  return (
    <section className="flex flex-col gap-2.5" data-usage-detail-host>
      {visibleProviders.length === 0 && elsewhereProviders.length === 0 ? (
        <div className={cn(USAGE_CARD_CLASS, "flex flex-col items-center justify-center py-9 text-center")}>
          <Gauge size={30} weight="regular" className="mb-3 text-muted-fg" />
          <div className={cn(USAGE_TEXT.body, "font-semibold text-fg")}>No provider CLIs detected</div>
          <div className={cn(USAGE_TEXT.detail, "mt-1.5 max-w-[44ch] text-muted-fg")}>
            Sign in to Claude Code or Codex in Settings &gt; Providers to start tracking usage here.
          </div>
        </div>
      ) : (
        <div className="usage-bento-grid">
          {providerRows.map((pair) => {
            // Auto-expand any provider in this row that has an undismissed error/unauthed
            // status, or the provider the user explicitly clicked.
            const autoAlertProviders = pair.filter((p) => {
              const st = snapshot?.providerStatus?.[p];
              return st && st.state !== "ok" && !dismissedStatuses[p];
            });
            const traysToShow: UsageProvider[] = [];
            for (const p of pair) {
              if (expandedProvider === p || autoAlertProviders.includes(p)) {
                traysToShow.push(p);
              }
            }
            const soloWide = pair.length === 1;
            return (
              <Fragment key={pair.join(":")}>
                {pair.map((provider) => {
                  const status = snapshot?.providerStatus?.[provider] ?? null;
                  const isExpanded = expandedProvider === provider;
                  return (
                    <ProviderBentoTile
                      key={provider}
                      provider={provider}
                      windows={windowsByProvider[provider] ?? []}
                      accounts={accounts}
                      connection={providerConnection(providerConnections, provider)}
                      status={status}
                      hasAlert={Boolean(status && status.state !== "ok" && !dismissedStatuses[provider])}
                      expanded={isExpanded}
                      wide={soloWide}
                      theme={theme}
                      nowMs={nowMs}
                      onToggle={() => setExpandedProvider((cur) => (cur === provider ? null : provider))}
                      onNavigate={onNavigate}
                    />
                  );
                })}
                {traysToShow.map((provider) => (
                  <ProviderDetailTray
                    key={`${provider}:tray`}
                    provider={provider}
                    windows={windowsByProvider[provider] ?? []}
                    accounts={accounts}
                    connection={providerConnection(providerConnections, provider)}
                    status={snapshot?.providerStatus?.[provider] ?? null}
                    dismissed={Boolean(dismissedStatuses[provider])}
                    messages={(snapshot?.providerMessages ?? []).filter((m) => m.provider === provider)}
                    spendControlReached={provider === "codex" && snapshot?.spendControlReached === true}
                    theme={theme}
                    nowMs={nowMs}
                    reducedMotion={reducedMotion}
                    onDismissStatus={() => dismissStatus(provider)}
                    onRefresh={refreshNow}
                    onNavigate={onNavigate}
                  />
                ))}
              </Fragment>
            );
          })}
          {elsewhereProviders.map((provider) => (
            <ReadElsewhereRow key={provider} provider={provider} theme={theme} onNavigate={onNavigate} />
          ))}
        </div>
      )}

      {extraUsage.length > 0 ? (
        <div className="grid grid-cols-1 gap-2.5">
          {extraUsage.map((extra) => (
            <ExtraUsageCard
              key={extra.provider}
              extra={extra}
              theme={theme}
              reducedMotion={reducedMotion}
            />
          ))}
        </div>
      ) : null}
    </section>
  );
}

// ── provider bento tile ──────────────────────────────────────────

function selectPrimaryAndSecondaryCards(cards: readonly LimitCard[]): {
  primary: LimitCard | null;
  secondary: LimitCard | null;
} {
  if (cards.length === 0) return { primary: null, secondary: null };
  const plan = cards.find((c) => c.label === "Weekly")
    ?? cards.find((c) => c.label === "Monthly")
    ?? cards[0]!;
  const secondary = cards.find((c) => c !== plan) ?? null;
  return { primary: plan, secondary };
}

function shortWindowTag(label: string): string {
  if (label === "5-hour") return "5h";
  if (label === "Weekly") return "Wk";
  if (label === "Monthly") return "Mo";
  return label;
}

function ProviderBentoTile({
  provider,
  windows,
  accounts,
  connection,
  status,
  hasAlert,
  expanded,
  wide,
  theme,
  nowMs,
  onToggle,
  onNavigate,
}: {
  provider: UsageProvider;
  windows: UsageWindow[];
  accounts: UsageAccountView[];
  connection: AiProviderConnectionStatus | null;
  status: UsageProviderStatus | null;
  hasAlert: boolean;
  expanded: boolean;
  wide: boolean;
  theme: ThemeId;
  nowMs: number;
  onToggle: () => void;
  onNavigate?: () => void;
}) {
  const providerLabel = humanizeProvider(provider);
  const brandColor = providerColor(provider, theme);
  const headerPreferences = useUsageHeaderPreferences();
  const shownInHeader = headerPreferences.providers[provider];
  const machineName = useUsageMachineName();

  const isAuthed = connection?.authAvailable !== false;
  const isUsageUnauthed = status?.state === "unauthed";
  const dim = windows.length === 0 && (!isAuthed || isUsageUnauthed);
  const usageUrl = status?.accountUrl ?? usageProviderAccountUrl(provider);
  const sourceLine = providerSourceLine(status, nowMs);

  const cards = useMemo(
    () => orderLimitCards(buildLimitCards(provider, windows, accounts, nowMs)),
    [provider, windows, accounts, nowMs],
  );
  const rows = useMemo(
    () => buildAccountRows(provider, windows, accounts, nowMs),
    [provider, windows, accounts, nowMs],
  );

  const { primary, secondary } = selectPrimaryAndSecondaryCards(cards);
  const left = primary ? Math.round(primary.percentLeft) : null;
  const level = primary ? usageLeftLevel(primary.percentLeft) : undefined;
  const soonestResetMs = primary
    ? primary.segments.reduce(
        (min, s) => (s.resetsInMs > 0 && s.resetsInMs < min ? s.resetsInMs : min),
        Number.POSITIVE_INFINITY,
      )
    : Number.POSITIVE_INFINITY;

  // Summarize the highest-signal secondary fact for the tile's 1-line footer.
  const accountCount = rows.length;
  let totalResets = 0;
  let readyResets = 0;
  let hotPaceLabel: string | null = null;
  let remoteMachineLabel: string | null = null;

  for (const row of rows) {
    const groups = resetGroupsOf(row.account?.resetCredits);
    const rowResets = groups.reduce((s, g) => s + g.count, 0);
    totalResets += rowResets;
    const tightest = row.cells.reduce<AccountLimitRow["cells"][number] | null>(
      (worst, cell) => (!worst || cell.segment.percentLeft < worst.segment.percentLeft ? cell : worst),
      null,
    );
    const atLimit = tightest != null && tightest.segment.percentLeft <= 0;
    if (atLimit && groups.some((g) => g.next && !g.blocked)) {
      readyResets += 1;
    }
    if (atLimit) {
      hotPaceLabel = "Limit hit";
    } else if (!hotPaceLabel) {
      const p = paceVisual(tightest?.segment.window.pacing);
      if (p?.tone === "hot") hotPaceLabel = p.label;
    }
    if (!remoteMachineLabel && row.account?.notSignedInHere && row.cells.length > 0 && row.account.readingFrom) {
      remoteMachineLabel = `On ${machineName(row.account.readingFrom.machineKey, row.account.readingFrom.label)}`;
    }
  }

  const footerBits: string[] = [];
  if (accountCount > 1) {
    footerBits.push(`${accountCount} accts`);
  } else if (remoteMachineLabel) {
    footerBits.push(remoteMachineLabel);
  } else if (totalResets > 0 && readyResets === 0) {
    footerBits.push(`${totalResets} ${totalResets === 1 ? "reset" : "resets"}`);
  }
  // Show secondary window on the tile when there's breathing room (no hot pace
  // pill crowding the narrow 2-column footer, or when the tile spans full width).
  if (secondary && (!hotPaceLabel || wide)) {
    footerBits.unshift(`${shortWindowTag(secondary.label)} ${Math.round(secondary.percentLeft)}%`);
  }

  const handleOpenSettings = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation();
      openProviderSettings(provider, onNavigate);
    },
    [onNavigate, provider],
  );

  return (
    <section
      data-provider-limits={provider}
      data-expanded={expanded || undefined}
      data-wide={wide || undefined}
      data-level={level}
      data-alert={hasAlert || undefined}
      className="usage-bento-tile"
      style={{ "--tile-brand": brandColor } as CSSProperties}
    >
      <div className="usage-bento-head" title={sourceLine}>
        <button
          type="button"
          className="usage-bento-title-btn"
          onClick={onToggle}
          aria-expanded={expanded}
          aria-label={`${expanded ? "Collapse" : "Expand"} ${providerLabel} details`}
        >
          <ProviderMark provider={provider} size={15} dim={dim} />
          <span className="usage-bento-name">{providerLabel}</span>
        </button>
        <span className="usage-provider-actions">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setUsageProviderVisible(provider, !shownInHeader);
            }}
            aria-label={`${shownInHeader ? "Hide" : "Show"} ${providerLabel} in usage bar`}
            aria-pressed={shownInHeader}
            title={`${shownInHeader ? "Hide" : "Show"} ${providerLabel} in usage bar`}
          >
            {shownInHeader ? <Eye size={12} weight="regular" /> : <EyeSlash size={12} weight="regular" />}
          </button>
          <button
            type="button"
            onClick={handleOpenSettings}
            aria-label={`Open ${providerLabel} settings`}
            title={`${providerLabel} settings`}
          >
            <GearSix size={12} weight="regular" />
          </button>
          {usageUrl ? (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                openExternalUrl(usageUrl);
              }}
              aria-label={`Open ${providerLabel} limits in browser`}
              title={`Open ${providerLabel} limits in browser`}
            >
              <ArrowSquareOut size={12} weight="regular" />
            </button>
          ) : null}
        </span>
      </div>

      <button
        type="button"
        className="usage-bento-hit"
        onClick={onToggle}
        aria-expanded={expanded}
      >
        <div className="usage-bento-hero">
          <div className="usage-bento-stat">
            {left != null ? (
              <>
                <div className={cn("usage-bento-pct", USAGE_NUMERIC_CLASS)} data-level={level}>
                  <span>{left}%</span>
                  <small>left</small>
                </div>
                <div className={cn("usage-bento-win", USAGE_NUMERIC_CLASS)}>
                  {primary?.label}
                  {Number.isFinite(soonestResetMs) ? ` · ${formatCountdown(soonestResetMs)}` : ""}
                </div>
              </>
            ) : dim ? (
              <div className="usage-bento-empty" data-tone="warn">Sign-in needed</div>
            ) : status?.state === "error" ? (
              <div className="usage-bento-empty" data-tone="warn">Couldn't refresh</div>
            ) : (
              <div className="usage-bento-empty">Waiting…</div>
            )}
          </div>
          <TileHeadroomRing percentLeft={left} brandColor={brandColor} />
        </div>

        <div className="usage-bento-foot">
          <span className="usage-bento-meta">
            {readyResets > 0 ? (
              <span className="usage-bento-pill" data-tone="ok">Reset ready</span>
            ) : hotPaceLabel ? (
              <span className="usage-bento-pill" data-tone="hot">
                <i aria-hidden="true" />
                {hotPaceLabel}
              </span>
            ) : null}
            {footerBits.length > 0 ? (
              <span className={cn("truncate", USAGE_NUMERIC_CLASS)}>{footerBits.join(" · ")}</span>
            ) : left != null && !hotPaceLabel && readyResets === 0 ? (
              <span className="truncate">
                {rows[0]?.account?.email ?? status?.accountEmail ?? "This machine"}
              </span>
            ) : null}
          </span>
          <CaretDown
            size={11}
            weight="bold"
            className="usage-bento-caret"
            data-open={expanded || undefined}
            aria-hidden="true"
          />
        </div>
      </button>
    </section>
  );
}

// ── inline expanded detail tray ──────────────────────────────────

function ProviderDetailTray({
  provider,
  windows,
  accounts,
  connection,
  status,
  dismissed,
  messages,
  spendControlReached,
  theme,
  nowMs,
  reducedMotion,
  onDismissStatus,
  onRefresh,
  onNavigate,
}: {
  provider: UsageProvider;
  windows: UsageWindow[];
  accounts: UsageAccountView[];
  connection: AiProviderConnectionStatus | null;
  status: UsageProviderStatus | null;
  dismissed: boolean;
  messages: NonNullable<UsageSnapshot["providerMessages"]>;
  spendControlReached: boolean;
  theme: ThemeId;
  nowMs: number;
  reducedMotion: boolean;
  onDismissStatus: () => void;
  onRefresh: () => Promise<UsageRefreshOutcome>;
  onNavigate?: () => void;
}) {
  const providerLabel = humanizeProvider(provider);
  const brandColor = providerColor(provider, theme);
  const isAuthed = connection?.authAvailable !== false;
  const isUsageUnauthed = status?.state === "unauthed";
  const usageUrl = status?.accountUrl ?? usageProviderAccountUrl(provider);
  const sourceLine = providerSourceLine(status, nowMs);
  const freshness = providerFreshness(status, accounts, provider, nowMs);

  const retryProvider = useCallback(async (): Promise<UsageRefreshOutcome> => {
    const outcome = await onRefresh();
    if (!outcome.ok) return outcome;
    const nextStatus = outcome.snapshot?.providerStatus?.[provider] ?? null;
    if (nextStatus && nextStatus.state !== "ok") {
      return { ok: false, snapshot: outcome.snapshot, error: nextStatus.message ?? null };
    }
    return outcome;
  }, [onRefresh, provider]);

  const handleOpenSettings = useCallback(() => {
    openProviderSettings(provider, onNavigate);
  }, [onNavigate, provider]);

  const statusNotice = status && status.state !== "ok" && !dismissed
    ? (
      <ProviderStatusNotice
        status={status}
        hasReadings={windows.length > 0}
        nowMs={nowMs}
        onRetry={retryProvider}
        onReconnect={handleOpenSettings}
        onDismiss={onDismissStatus}
      />
    )
    : null;

  const rows = buildAccountRows(provider, windows, accounts, nowMs);
  const dim = windows.length === 0 && (!isAuthed || isUsageUnauthed);
  const identityRows: AccountLimitRow[] = rows.length > 0
    ? rows
    : statusNotice || dim
      ? []
      : [{ key: `${provider}:this-machine`, provider, account: null, cells: [] }];

  return (
    <div
      className="usage-bento-tray"
      data-provider-tray={provider}
      style={{ "--tile-brand": brandColor } as CSSProperties}
    >
      <div className="usage-bento-tray-head">
        <ProviderMark provider={provider} size={13} dim={dim} />
        <span className="usage-bento-tray-title">{providerLabel}</span>
        {rows.length > 1 ? (
          <span className="usage-provider-source">{rows.length} accounts</span>
        ) : freshness ? (
          <span className="usage-provider-source">{freshness}</span>
        ) : null}
      </div>

      <div className="usage-provider-body">
        {spendControlReached ? <NoticeRow message="Spending cap reached" /> : null}
        {statusNotice}
        {messages.slice(0, 1).map((message) => (
          <Banner
            key={message.id}
            layout="inline"
            model={{
              id: `usage-message:${message.id}`,
              tone: "info",
              title: message.kind === "headline" ? "Notice" : "Update",
              detail: message.message,
            }}
          />
        ))}
        {identityRows.map((row) => (
          <UsageAccountRow
            key={row.key}
            row={row}
            pin={null}
            providerTitle={sourceLine}
            fallbackAccountUrl={usageUrl}
            fallbackEmail={status?.accountEmail ?? null}
            nowMs={nowMs}
            reducedMotion={reducedMotion}
            dim={dim}
          />
        ))}
        {rows.length > 0 ? null : dim ? (
          statusNotice ? null : (
            <NoticeRow
              message={status?.message ?? "Not signed in"}
              actionLabel="Reconnect"
              onAction={handleOpenSettings}
            />
          )
        ) : status?.state === "error" ? (
          <div className="usage-footnote px-1.5">
            {status.message ?? "Couldn't reach this provider — retrying"}
          </div>
        ) : (
          <div className="usage-footnote px-1.5">Waiting for the first reading</div>
        )}
      </div>
    </div>
  );
}

/** A provider with no reading here (`USAGE_READ_ELSEWHERE`): its logo, one line, and the provider's page. */
function ReadElsewhereRow({
  provider,
  theme,
  onNavigate,
}: {
  provider: UsageProvider;
  theme: ThemeId;
  onNavigate?: () => void;
}) {
  const providerLabel = humanizeProvider(provider);
  const brandColor = providerColor(provider, theme);
  const url = usageProviderAccountUrl(provider);
  const elsewhere = USAGE_READ_ELSEWHERE[provider];
  return (
    <section
      data-provider-limits={provider}
      data-wide="true"
      className="usage-bento-tile usage-bento-elsewhere"
      style={{ "--tile-brand": brandColor } as CSSProperties}
    >
      <div className="usage-bento-head">
        <span className="usage-bento-title-btn">
          <ProviderMark provider={provider} size={15} />
          <span className="usage-bento-name">{providerLabel}</span>
        </span>
        <span className="usage-provider-actions">
          <button
            type="button"
            onClick={() => openProviderSettings(provider, onNavigate)}
            aria-label={`Open ${providerLabel} settings`}
            title={`${providerLabel} settings`}
          >
            <GearSix size={12} weight="regular" />
          </button>
          {url ? (
            <button
              type="button"
              onClick={() => openExternalUrl(url)}
              aria-label={`Open ${providerLabel} limits in browser`}
              title={`Open ${providerLabel} limits in browser`}
            >
              <ArrowSquareOut size={12} weight="regular" />
            </button>
          ) : null}
        </span>
      </div>
      <div className="usage-footnote px-2.5 pb-2.5">
        {`${BRAND.NAME} has no ${providerLabel} reading on this machine. ${elsewhere?.where ?? ""}`}
        {(elsewhere?.links ?? []).map((link) => (
          <span key={link.url}>
            {" "}
            <button
              type="button"
              onClick={() => openExternalUrl(link.url)}
              className="underline underline-offset-2 hover:text-fg"
            >
              {link.label}
            </button>
          </span>
        ))}
      </div>
    </section>
  );
}

function ProviderHeading({
  provider,
  label,
  usageUrl,
}: {
  provider: UsageProvider;
  label: string;
  usageUrl?: string;
}) {
  return (
    <div className="flex items-center gap-2">
      <ProviderMark provider={provider} size={16} />
      <span className={cn(USAGE_TEXT.body, "font-semibold tracking-[-0.01em] text-fg")}>{label}</span>
      {usageUrl ? (
        <button
          type="button"
          onClick={() => openExternalUrl(usageUrl)}
          className="inline-flex h-5 w-5 items-center justify-center rounded text-muted-fg hover:bg-muted hover:text-fg"
          aria-label={`Open ${label} usage in browser`}
          title={`Open ${label} usage in browser`}
        >
          <ArrowSquareOut size={12} weight="regular" />
        </button>
      ) : null}
    </div>
  );
}

// ── extra usage (monthly spend) ──────────────────────────────────

const ISO_4217 = /^[A-Za-z]{3}$/;

function ExtraUsageCard({
  extra,
  theme,
  reducedMotion,
}: {
  extra: ExtraUsage;
  theme: ThemeId;
  reducedMotion: boolean;
}) {
  if (!extra.isEnabled) return null;
  if (extra.provider === "cursor") return null;

  const providerLabel = humanizeProvider(extra.provider);
  const tone = providerColor(extra.provider, theme);
  const usedUsd = extra.usedCreditsUsd;
  const limitUsd = extra.monthlyLimitUsd;
  const percent = limitUsd > 0 ? Math.max(0, Math.min(100, (usedUsd / limitUsd) * 100)) : 0;
  const fillColor = usagePressureColor(percent, tone);
  const currency = ISO_4217.test(extra.currency) ? extra.currency.toUpperCase() : "USD";
  const formatUsd = (v: number) => formatCost(v, currency);

  return (
    <div className={cn(USAGE_CARD_CLASS, "px-3.5 py-3")}>
      <div className="flex items-center justify-between gap-3">
        <ProviderHeading
          provider={extra.provider}
          label={`${providerLabel} extra usage`}
          usageUrl={usageProviderAccountUrl(extra.provider)}
        />
        <span className={cn(USAGE_TEXT.detail, USAGE_NUMERIC_CLASS, "text-fg")}>
          {formatUsd(usedUsd)}
          {limitUsd > 0 ? <span className="text-muted-fg"> / {formatUsd(limitUsd)}</span> : null}
        </span>
      </div>

      {limitUsd > 0 ? (
        <div className={cn("mt-2 h-2 w-full", USAGE_BAR_TRACK_CLASS)}>
          <div
            className="h-full rounded-full"
            style={{
              width: `${percent}%`,
              background: fillColor,
              transition: reducedMotion ? undefined : "width 700ms cubic-bezier(0.22,1,0.36,1)",
            }}
          />
        </div>
      ) : (
        <div className={cn(USAGE_TEXT.micro, "mt-1.5 text-muted-fg")}>No monthly limit configured</div>
      )}
    </div>
  );
}
