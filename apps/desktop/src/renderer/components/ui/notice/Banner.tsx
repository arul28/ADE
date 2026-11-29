import { useState, type CSSProperties, type ReactNode } from "react";
import { NoticeActions, NoticeCloseButton, NoticeIcon, type NoticeAction } from "./NoticeParts";
import { useNoticeFailure, type NoticeReport } from "./NoticeReport";
import { NOTICE_DOCKED_SURFACE, NOTICE_FLOAT_SURFACE, NOTICE_NIGHT_SURFACE, noticeTone, type NoticeTone } from "./noticeTones";

/**
 * ADE's one banner. Every banner in the app — the app-wide ones the
 * `AppBannerHost` stacks under the top bar, the short floating prompts at the
 * top center, and the ones a single tab or panel shows about itself — renders
 * through this component, so they read as one family: a card surface, a
 * tone-tinted icon tile (or a logo), sans type, pill actions, a quiet ×.
 *
 * Four layouts, one look:
 * - `docked`     an app-level state that lasts (signed out, update stuck, relay
 *                down). In flow under the top bar; pushes content, never covers it.
 * - `floating`   a short, one-line prompt you act on or wave away (a link in the
 *                clipboard). Top center, over the app.
 * - `inline`     a banner about one surface (a lane needs a rebase), placed by
 *                that surface inside its own layout.
 * - `suggestion` a situational suggestion: ADE saw a signal that a feature
 *                would help now. A small card in the bottom-right corner
 *                (`AppSuggestionStack`): a quiet eyebrow, a title that says
 *                what the feature is, one "why now" line, one primary action
 *                and "Not now".
 *
 * Feature code never styles a banner; it picks a tone, an icon, words, actions.
 *
 * Every banner that reports a failure (`error` tone, or any banner given a
 * `report`) is the same template: a × even when the owner set none, a "Report"
 * pill after the owner's actions, the raw error as one quiet line under the
 * text that opens to the full error, and one Sentry log.
 */

export type BannerLayout = "docked" | "floating" | "inline" | "suggestion";
export type BannerSurface = "card" | "night";

export type BannerDismiss =
  | false
  /** Durable: remembered in `bannerDismiss.ts` until the fingerprint changes. */
  | { key: string; fingerprint: string }
  /** The owner decides what dismissing means (in-memory, a snooze, a store). */
  | {
      onDismiss: () => void;
      title?: string;
      /** Accessible name for the ×; defaults to `Dismiss: <title>`. */
      label?: string;
    };

export type BannerModel = {
  /** Stable identity for one logical banner (React key, registry key). */
  id: string;
  tone: NoticeTone;
  /** A logo or feature glyph; defaults to the tone's icon. */
  icon?: ReactNode;
  title: ReactNode;
  /** Secondary line. Wraps; in a floating pill it turns the pill into a card. */
  detail?: ReactNode;
  actions?: NoticeAction[];
  /**
   * `false`/omitted = not dismissable, except a failure banner (error tone or a
   * `report`), which always gets a × that hides it until its text changes.
   */
  dismiss?: BannerDismiss;
  /**
   * The failure behind this banner, for its error line, "Report" and Sentry.
   * Error-tone banners get one from their own words; pass one to say more, to
   * give a warning that is really a failure the same treatment, or `false` for
   * an error that is the person's to fix (a field left empty).
   */
  report?: NoticeReport | false;
  /** Work is in flight (spinner in the icon tile). */
  busy?: boolean;
  /** Accessible name when `title` is not plain text. */
  ariaLabel?: string;
  /** Extra content under the text (chips, a progress line). Keep it small. */
  extra?: ReactNode;
  /** Inline failure line under the text ("Rebase failed: …"). */
  error?: string;
  /**
   * The quiet label above a `suggestion` card's title. Defaults to "Suggestion";
   * null drops it and sets the title beside the icon instead.
   */
  eyebrow?: string | null;
  /**
   * `suggestion` only: the card's colour (its glow, icon tile and eyebrow), a
   * hex. A tip card wears its ADE Tips group's hue; defaults to ADE violet.
   */
  hue?: string;
  /**
   * `suggestion` only: a screenshot of the feature, peeking out of the card's
   * corner. `large` gives it a row of its own under the buttons, for the tips
   * that are large tiles in ADE Tips.
   */
  art?: { src: string; alt: string; large?: boolean };
};

export function isDurableDismiss(
  dismiss: BannerDismiss | undefined,
): dismiss is { key: string; fingerprint: string } {
  return Boolean(dismiss && "key" in dismiss);
}

export function Banner({
  model,
  layout = "inline",
  onDurableDismiss,
  style,
  testId,
  announce = true,
  surface = "card",
}: {
  model: BannerModel;
  layout?: BannerLayout;
  /** Called for a durable dismiss; the host records it. */
  onDurableDismiss?: (dismiss: { key: string; fingerprint: string }) => void;
  /** Outer spacing only (margins, width). Never colours or type. */
  style?: CSSProperties;
  /** `data-testid` on the banner's root. */
  testId?: string;
  /**
   * False: the banner takes no `alert`/`status` role (a note to read, or a
   * caller that has its own live region). The suggestion layout ignores it.
   */
  announce?: boolean;
  /**
   * What the banner sits on. `card` (the default): the app's card, in the
   * app's theme. `night`: a panel that is dark in every theme (the ADE Cloud
   * hero's sky), so the banner is frosted glass with dark-theme colours.
   * Inline layout only.
   */
  surface?: BannerSurface;
}): JSX.Element {
  if (layout === "suggestion") return <SuggestionCard model={model} style={style} testId={testId} />;
  return <NoticeBanner model={model} layout={layout} onDurableDismiss={onDurableDismiss} style={style} testId={testId} announce={announce} surface={surface} />;
}

function NoticeBanner({
  model,
  layout,
  onDurableDismiss,
  style,
  testId,
  announce,
  surface: surfaceKind,
}: {
  model: BannerModel;
  layout: Exclude<BannerLayout, "suggestion">;
  onDurableDismiss?: (dismiss: { key: string; fingerprint: string }) => void;
  style?: CSSProperties;
  testId?: string;
  announce: boolean;
  surface: BannerSurface;
}): JSX.Element | null {
  const failure = useNoticeFailure({
    report: model.report,
    tone: model.tone,
    id: model.id,
    title: model.title,
    ariaLabel: model.ariaLabel,
    detail: model.detail,
    error: model.error,
  });
  const report = failure.report;
  // A failure banner the owner made no way to close still closes: this exact
  // failure stays hidden, and a different one shows.
  const ownFingerprint = report ? `${report.headline}\u0000${report.technicalDetail ?? ""}` : null;
  const [hiddenFingerprint, setHiddenFingerprint] = useState<string | null>(null);
  if (ownFingerprint && !model.dismiss && hiddenFingerprint === ownFingerprint) return null;
  const tokens = noticeTone(model.tone);
  const floating = layout === "floating";
  // Docked banners share the inline wrapping row: in a narrow window the
  // actions drop under the text instead of crushing it.
  const inline = layout !== "floating";
  const compactPill = floating && !model.detail && !model.extra && !model.error && !report;
  const hasBody = Boolean(model.detail || model.extra || model.error || failure.body);
  const actions = failure.action ? [...(model.actions ?? []), failure.action] : model.actions;
  const name = model.ariaLabel ?? (typeof model.title === "string" ? model.title : "notice");

  const dismiss: BannerDismiss | null = model.dismiss
    || (ownFingerprint ? { onDismiss: () => setHiddenFingerprint(ownFingerprint) } : null);
  const handleDismiss = dismiss
    ? () => {
        if ("onDismiss" in dismiss) dismiss.onDismiss();
        else onDurableDismiss?.(dismiss);
      }
    : null;

  const surface: CSSProperties = floating
    ? {
        ...NOTICE_FLOAT_SURFACE,
        // 18px reads as a full pill at one line (~34px tall) and degrades to a
        // rounded card when a long prompt wraps, instead of a stretched lozenge.
        borderRadius: compactPill ? 18 : 14,
        padding: compactPill ? "5px 6px 5px 14px" : "10px 10px 10px 12px",
        border: `1px solid ${tokens.edge}`,
      }
    : surfaceKind === "night"
      ? {
          ...NOTICE_NIGHT_SURFACE,
          padding: hasBody ? "9px 10px 9px 11px" : "7px 10px 7px 11px",
        }
      : {
          ...NOTICE_DOCKED_SURFACE,
          borderRadius: 10,
          padding: hasBody ? "8px 8px 8px 9px" : "6px 8px 6px 9px",
          border: `1px solid ${tokens.edge}`,
        };

  const text = (
    <div
      style={{ display: "flex", flexDirection: "column", gap: 2, minWidth: 0, flex: inline ? "1 1 180px" : 1 }}
    >
      <span
        style={{
          fontSize: compactPill ? 12 : 12.5,
          fontWeight: compactPill ? 500 : 600,
          lineHeight: 1.35,
          color: "var(--color-fg)",
          // Wrap rather than truncate (a clipped error loses its meaning), and
          // let an unbroken URL, path or token break instead of spilling out.
          overflowWrap: "anywhere",
        }}
      >
        {model.title}
      </span>
      {model.detail ? (
        <span style={{ fontSize: 11.5, lineHeight: 1.45, color: "var(--color-muted-fg)", overflowWrap: "anywhere" }}>
          {model.detail}
        </span>
      ) : null}
      {model.extra ? <div data-ph-mask="" style={{ marginTop: 4 }}>{model.extra}</div> : null}
      {model.error ? (
        <span style={{ fontSize: 11.5, fontWeight: 500, lineHeight: 1.45, color: noticeTone("error").text, overflowWrap: "anywhere" }}>
          {model.error}
        </span>
      ) : null}
      {failure.body}
    </div>
  );

  return (
    <div
      role={announce ? (model.tone === "error" ? "alert" : "status") : undefined}
      aria-label={model.ariaLabel}
      data-testid={testId}
      data-notice-tone={model.tone}
      data-banner-id={model.id}
      data-banner-layout={layout}
      // A night surface is dark in every theme: its subtree reads the dark theme's tokens.
      data-theme={surfaceKind === "night" ? "dark" : undefined}
      data-ph-unmask=""
      className={floating ? "ade-notice-float-enter" : layout === "docked" ? "ade-notice-dock-enter" : undefined}
      style={{
        display: "flex",
        alignItems: compactPill || !hasBody ? "center" : "flex-start",
        gap: compactPill ? 9 : 10,
        minWidth: 0,
        fontFamily: "var(--font-sans)",
        color: "var(--color-fg)",
        ...surface,
        ...style,
      }}
    >
      <NoticeIcon tone={model.tone} icon={model.icon} busy={model.busy} size="sm" bare={compactPill} />
      {inline ? (
        // Inline banners live in panes that can be ~320px wide: the text and the
        // actions share one wrapping row, so the actions drop under the text
        // instead of crushing it, while the × stays pinned top-right.
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            columnGap: 10,
            rowGap: 6,
            minWidth: 0,
            flex: 1,
          }}
        >
          {text}
          {/* Held to the row's width: in a narrow column the buttons wrap instead of running off the edge. */}
          <NoticeActions actions={actions} tone={model.tone} size="sm" style={{ flexShrink: 0, maxWidth: "100%" }} />
        </div>
      ) : (
        <>
          {text}
          <NoticeActions
            actions={actions}
            tone={model.tone}
            size="sm"
            style={{ flexShrink: 0, flexWrap: "nowrap", alignSelf: "center" }}
          />
        </>
      )}
      {handleDismiss ? (
        <NoticeCloseButton
          onClick={handleDismiss}
          label={dismiss && "onDismiss" in dismiss && dismiss.label ? dismiss.label : `Dismiss: ${name}`}
          title={dismiss && "onDismiss" in dismiss && dismiss.title ? dismiss.title : "Dismiss"}
        />
      ) : null}
    </div>
  );
}

/**
 * The `suggestion` layout, drawn like a tile on ADE Tips' wall
 * (`.ade-suggest-card` in `notice.css`): a rounded plane with a hairline and a
 * lit top edge, the card's hue glowing from a corner, a big tinted icon, the
 * eyebrow in the serif italic, and, when there is one, a screenshot of the
 * feature coming out of the bottom-right corner beside the actions. Not a
 * state and not an alarm: the tone shows only on the primary action. The
 * owner passes exactly two actions, the primary and "Not now"; "Not now" is
 * the dismissal, so the card draws no ×.
 */
function SuggestionCard({
  model,
  style,
  testId,
}: {
  model: BannerModel;
  style?: CSSProperties;
  testId?: string;
}): JSX.Element {
  const art = model.art ? (
    <div className="ade-suggest-art" data-size={model.art.large ? "large" : undefined}>
      <img src={model.art.src} alt={model.art.alt} loading="lazy" decoding="async" draggable={false} />
    </div>
  ) : null;
  return (
    <section
      role="status"
      aria-label={model.ariaLabel ?? (typeof model.title === "string" ? model.title : "Suggestion")}
      data-testid={testId}
      data-notice-tone={model.tone}
      data-banner-id={model.id}
      data-banner-layout="suggestion"
      data-ph-unmask=""
      data-has-art={model.art ? "true" : undefined}
      className="ade-suggest-card"
      style={{ ...(model.hue ? ({ "--suggest-hue": model.hue } as CSSProperties) : null), ...style }}
    >
      <div className="ade-suggest-head">
        <span className="ade-suggest-icon" aria-hidden>
          {model.busy ? <NoticeIcon tone={model.tone} busy size="sm" /> : model.icon ?? <NoticeIcon tone={model.tone} size="sm" />}
        </span>
        {model.eyebrow === null ? (
          <span className="ade-suggest-title" data-in-head="true">{model.title}</span>
        ) : (
          <span className="ade-suggest-eyebrow">{model.eyebrow ?? "Suggestion"}</span>
        )}
      </div>
      <div className="ade-suggest-text">
        {model.eyebrow === null ? null : <span className="ade-suggest-title">{model.title}</span>}
        {model.detail ? <span className="ade-suggest-detail">{model.detail}</span> : null}
        {model.extra ? <div data-ph-mask="" style={{ marginTop: 4 }}>{model.extra}</div> : null}
        {model.error ? (
          <span style={{ fontSize: 11.5, fontWeight: 500, lineHeight: 1.45, color: noticeTone("error").text, overflowWrap: "anywhere" }}>
            {model.error}
          </span>
        ) : null}
      </div>
      <div className="ade-suggest-foot">
        <NoticeActions actions={model.actions} tone={model.tone} size="md" />
        {model.art && !model.art.large ? art : null}
      </div>
      {model.art?.large ? art : null}
    </section>
  );
}
