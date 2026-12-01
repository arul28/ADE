import { useMemo, useState, type CSSProperties } from "react";
import { Fire, ShareNetwork } from "@phosphor-icons/react";
import type { AdeUsageStats } from "../../../shared/types/usage";
import { useAppStore } from "../../state/appStore";
import { useAccountStatus } from "../../lib/account";
import { formatCompact } from "../../lib/format";
import { showToast } from "../app/toast/toastStore";
import { ShareImageDialog } from "../shared/ShareImageDialog";
import { providerColor } from "./providerColors";
import { humanizeProvider } from "./usageProviderNames";
import { buildMonthRecap, type MonthRecap } from "./usageMonthModel";
import { drawMonthShareCard, type MonthShareData } from "./monthShareCard";

/**
 * "November so far": the month across every machine on the account, from the
 * account-wide stats read Home already makes (no read of its own). Active
 * days and the streak lead; sessions, PRs landed and tokens follow; one bar a
 * day, tall on busy days and tinted by the provider that did most of it; the
 * token split under it. Share draws the same numbers as an image.
 *
 * `compact` is the top-bar popover's version (420px); the full one sits in
 * Settings › Usage.
 */

const OTHER_COLOR = "var(--kit-text-3, var(--color-muted-fg))";
/** "Other" on the share image, which has no theme variables. */
const OTHER_COLOR_SHARE = "rgba(255,255,255,0.35)";
const SPLIT_SHOWN = 3;

export function UsageMonthCard({ stats, compact = false }: { stats: AdeUsageStats; compact?: boolean }) {
  const theme = useAppStore((state) => state.theme);
  const { status } = useAccountStatus();
  const recap = useMemo(() => buildMonthRecap(stats), [stats]);
  const [shareUrl, setShareUrl] = useState<string | null>(null);
  const [drawing, setDrawing] = useState(false);

  const split = useMemo(() => splitProviders(recap, theme, OTHER_COLOR), [recap, theme]);

  if (recap.activeDays === 0) {
    return (
      <section className="usage-month" data-compact={compact || undefined} aria-label={recap.label}>
        <MonthEyebrow recap={recap} />
        <p className="usage-month-empty">
          {recap.current
            ? "Nothing yet this month. Days you work show up here, from every computer."
            : `Nothing in ${recap.monthName}. Days you work show up here, from every computer.`}
        </p>
      </section>
    );
  }

  const openShare = async () => {
    const data: MonthShareData = {
      recap,
      userName: status.signedIn ? status.name?.trim() || null : null,
      providers: splitProviders(recap, "dark", OTHER_COLOR_SHARE),
    };
    setDrawing(true);
    try {
      setShareUrl(await drawMonthShareCard(data));
    } catch (error) {
      showToast({ tone: "error", title: "Couldn't draw the card", message: error instanceof Error ? error.message : String(error) });
    } finally {
      setDrawing(false);
    }
  };

  const streak = recap.current && recap.currentStreak > 1 ? recap.currentStreak : null;

  return (
    <section className="usage-month" data-compact={compact || undefined} aria-label={recap.label}>
      <div className="usage-month-head">
        <MonthEyebrow recap={recap} />
        <button
          type="button"
          className="kit-icon-btn usage-month-share"
          title="Share as an image"
          aria-label={`Share ${recap.label} as an image`}
          disabled={drawing}
          onClick={() => void openShare()}
        >
          <ShareNetwork size={13} />
        </button>
      </div>

      <div className="usage-month-hero">
        <span className="usage-month-days">{recap.activeDays}</span>
        <span className="usage-month-days-label">
          active {recap.activeDays === 1 ? "day" : "days"}
          <span className="usage-month-of"> of {recap.elapsedDays}</span>
        </span>
        {streak ? (
          <span className="usage-month-streak" title={`Something happened every day for the last ${streak} days`}>
            <Fire size={12} weight="fill" aria-hidden />
            {streak}-day streak
          </span>
        ) : recap.longestStreak > 1 ? (
          <span className="usage-month-streak" data-quiet title="The longest run of active days this month">
            best run {recap.longestStreak} days
          </span>
        ) : null}
      </div>

      <div className="usage-month-strip" role="img" aria-label={`Activity each day of ${recap.label}`}>
        {recap.days.map((day) => (
          <span
            key={day.date}
            className="usage-month-bar"
            data-level={day.level}
            data-future={day.future || undefined}
            data-busiest={recap.busiest?.date === day.date || undefined}
            title={day.future ? undefined : `${recap.monthName} ${day.day}${day.topProvider ? ` · mostly ${humanizeProvider(day.topProvider)}` : ""}`}
            style={day.topProvider ? ({ "--bar-tint": providerColor(day.topProvider, theme) } as CSSProperties) : undefined}
          />
        ))}
      </div>
      <div className="usage-month-axis" aria-hidden>
        <span>1</span>
        <span>{Math.ceil(recap.days.length / 2)}</span>
        <span>{recap.days.length}</span>
      </div>

      <dl className="usage-month-stats">
        <div>
          <dd>{recap.counts ? `${formatCompact(recap.counts.sessions)}${recap.counts.partial ? "+" : ""}` : "—"}</dd>
          <dt>sessions</dt>
        </div>
        <div>
          <dd>{recap.counts ? formatCompact(recap.counts.prs) : "—"}</dd>
          <dt>PRs landed</dt>
        </div>
        {compact ? null : (
          <div>
            <dd>{recap.counts ? formatCompact(recap.counts.commits) : "—"}</dd>
            <dt>commits</dt>
          </div>
        )}
        <div>
          <dd>{recap.tokens > 0 ? formatCompact(recap.tokens) : "—"}</dd>
          <dt>tokens</dt>
        </div>
      </dl>

      {split.length ? (
        <div className="usage-month-split">
          <div className="usage-month-split-bar" aria-hidden>
            {split.map((entry) => (
              <i key={entry.id} style={{ flexGrow: entry.share, background: entry.color }} />
            ))}
          </div>
          <div className="usage-month-split-legend">
            {split.map((entry) => (
              <span key={entry.id}>
                <i style={{ background: entry.color }} aria-hidden />
                {entry.name} <b>{Math.round(entry.share * 100)}%</b>
              </span>
            ))}
          </div>
        </div>
      ) : null}

      {shareUrl ? (
        <ShareImageDialog
          url={shareUrl}
          alt={`${recap.label}: ${recap.activeDays} active days`}
          title={`Share ${recap.label}`}
          description="An image of the month's numbers across your computers. Nothing is uploaded."
          fileName={`daex-${recap.key}.png`}
          onClose={() => setShareUrl(null)}
        />
      ) : null}
    </section>
  );
}

function MonthEyebrow({ recap }: { recap: MonthRecap }) {
  return (
    <span className="usage-month-eyebrow">
      {recap.monthName}
      <span>{recap.current ? " · so far" : " · recap"}</span>
    </span>
  );
}

/** The top providers by tokens, the rest as one "Other". */
function splitProviders(recap: MonthRecap, theme: Parameters<typeof providerColor>[1], otherColor: string) {
  const top = recap.providers.slice(0, SPLIT_SHOWN).map((entry) => ({
    id: entry.id,
    name: humanizeProvider(entry.id),
    color: providerColor(entry.id, theme),
    share: entry.share,
  }));
  const rest = recap.providers.slice(SPLIT_SHOWN).reduce((sum, entry) => sum + entry.share, 0);
  return rest > 0.005 ? [...top, { id: "other", name: "Other", color: otherColor, share: rest }] : top;
}
