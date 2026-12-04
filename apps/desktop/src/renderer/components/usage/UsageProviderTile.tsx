import { useCallback, useMemo, type CSSProperties } from "react";
import { ArrowSquareOut, CaretDown, Eye, EyeSlash, GearSix } from "@phosphor-icons/react";
import type {
  AiProviderConnectionStatus,
  UsageProvider,
  UsageProviderStatus,
  UsageWindow,
} from "../../../shared/types";
import { USAGE_READ_ELSEWHERE, usageProviderAccountUrl } from "../../../shared/types";
import { BRAND } from "../../../shared/brand";
import { navigateToAppTarget, openExternalUrl } from "../../lib/openExternal";
import type { ThemeId } from "../../state/appStore";
import { cn } from "../ui/cn";
import { providerColor } from "./providerColors";
import { ProviderMark } from "./UsageAccountRow";
import { USAGE_NUMERIC_CLASS, usageLeftLevel, usageLeftLevelColor } from "./usageDesign";
import { setUsageProviderVisible, useUsageHeaderPreferences } from "./usageHeaderPreferences";
import {
  type AccountLimitRow,
  type UsageAccountView,
  accountTightestCell,
  buildAccountRows,
  buildLimitCards,
  orderLimitCards,
  selectPrimaryAndSecondaryCards,
} from "./usageLimitModel";
import { useUsageMachineName } from "./usageMachineNames";
import { humanizeProvider } from "./usageProviderNames";
import { resetGroupsOf } from "./UsageResetCredits";
import { formatCountdown, formatUpdatedAge, paceVisual } from "./usageWindowFormat";

export function openProviderSettings(provider: UsageProvider, onNavigate?: () => void): void {
  onNavigate?.();
  navigateToAppTarget({
    kind: "settings",
    entryId: `agents.provider.${provider}`,
    tab: "agents",
    anchor: `ai-provider-${provider}`,
  });
}

function providerSourceLabel(status: UsageProviderStatus | null): string {
  if (status?.source === "oauth") return "OAuth";
  if (status?.source === "http") return "HTTP";
  if (status?.source === "cli") return "CLI";
  return "Waiting";
}

/** "OAuth · 2m ago" — where the reading came from and how old it is. Tooltip only. */
export function providerSourceLine(status: UsageProviderStatus | null, nowMs: number): string {
  return `${providerSourceLabel(status)} · ${formatUpdatedAge(status?.updatedAt ?? status?.lastSuccessAt, nowMs)}`;
}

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

function summarizeRows(
  rows: readonly AccountLimitRow[],
  machineName: (machineKey: string, label: string) => string,
) {
  let totalResets = 0;
  let readyResets = 0;
  let hotPaceLabel: string | null = null;
  let remoteMachineLabel: string | null = null;

  for (const row of rows) {
    const groups = resetGroupsOf(row.account?.resetCredits);
    totalResets += groups.reduce((sum, group) => sum + group.count, 0);
    if (!remoteMachineLabel && (row.account?.notSignedInHere || row.account?.readingFrom) && row.cells.length > 0) {
      const name = row.account.readingFrom
        ? machineName(row.account.readingFrom.machineKey, row.account.readingFrom.label)
        : "";
      remoteMachineLabel = name ? `On ${name}` : "Other machine";
    }
    if (row.account?.login === "signed_out") continue;
    const tightest = accountTightestCell(row.cells);
    const atLimit = tightest != null && tightest.segment.percentLeft <= 0;
    if (atLimit && groups.some((group) => group.next && !group.blocked)) {
      readyResets += 1;
    }
    if (atLimit) {
      hotPaceLabel = "Limit hit";
    } else if (!hotPaceLabel) {
      const pace = paceVisual(tightest?.segment.window.pacing);
      if (pace?.tone === "hot") hotPaceLabel = pace.label;
    }
  }

  return { totalResets, readyResets, hotPaceLabel, remoteMachineLabel };
}

function renderEmptyStat(dim: boolean, status: UsageProviderStatus | null) {
  if (dim) return <div className="usage-bento-empty" data-tone="warn">Sign-in needed</div>;
  if (status?.state === "error") return <div className="usage-bento-empty" data-tone="warn">Couldn't refresh</div>;
  return <div className="usage-bento-empty">Waiting…</div>;
}

export function ProviderBentoTile({
  provider,
  trayId,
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
  trayId: string;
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
        (min, segment) => (segment.resetsInMs > 0 && segment.resetsInMs < min ? segment.resetsInMs : min),
        Number.POSITIVE_INFINITY,
      )
    : Number.POSITIVE_INFINITY;

  const { totalResets, readyResets, hotPaceLabel, remoteMachineLabel } = useMemo(
    () => summarizeRows(rows, machineName),
    [rows, machineName],
  );

  const footerBits: string[] = [];
  if (rows.length > 1) {
    footerBits.push(`${rows.length} accounts`);
  } else if (remoteMachineLabel) {
    footerBits.push(remoteMachineLabel);
  } else if (totalResets > 0 && readyResets === 0) {
    footerBits.push(`${totalResets} ${totalResets === 1 ? "reset" : "resets"}`);
  }
  if (secondary && (!hotPaceLabel || wide)) {
    footerBits.unshift(`${secondary.label} ${Math.round(secondary.percentLeft)}%`);
  }

  const handleOpenSettings = useCallback(
    (event: React.MouseEvent) => {
      event.stopPropagation();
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
        <span className="usage-bento-title">
          <ProviderMark provider={provider} size={15} dim={dim} />
          <span className="usage-bento-name">{providerLabel}</span>
        </span>
        <span className="usage-provider-actions">
          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation();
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
              onClick={(event) => {
                event.stopPropagation();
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
        aria-controls={expanded ? trayId : undefined}
        aria-label={`${expanded ? "Collapse" : "Expand"} ${providerLabel} details${left != null ? ` · ${left}% left` : ""}`}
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
            ) : (
              renderEmptyStat(dim, status)
            )}
          </div>
          <TileHeadroomRing percentLeft={primary?.percentLeft ?? null} brandColor={brandColor} />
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

/** A provider with no reading here (`USAGE_READ_ELSEWHERE`): its logo, one line, and the provider's page. */
export function ReadElsewhereRow({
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
      className="usage-bento-tile"
      style={{ "--tile-brand": brandColor } as CSSProperties}
    >
      <div className="usage-bento-head">
        <span className="usage-bento-title">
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
