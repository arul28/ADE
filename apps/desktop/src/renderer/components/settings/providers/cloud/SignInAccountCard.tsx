/**
 * One sign-in on the DAEX Cloud page: its name, where it came from, who renewed
 * it, whether DAEX Cloud uses it, its switch, and Remove. The look of
 * `AccountCard`; the page decides what it says (`adeCloudPageModel.ts`) and
 * runs every write.
 */
import { COLORS, SANS_FONT, outlineButton } from "../../../lanes/laneDesignTokens";
import { NoticeBadge } from "../../../ui/notice/NoticeParts";
import { SettingsToggle } from "../../primitives";
import { AccountCardFrame, CardOverflowMenu, accountCardLine as line } from "./accountCardParts";
import type { SignInCardModel } from "./adeCloudPageModel";
import { BRAND } from "../../../../../shared/brand";

export function SignInAccountCard({
  card,
  busy,
  onUse,
  onSwitch,
  onRemove,
}: {
  card: SignInCardModel;
  /** A write for this card waits: its controls wait too. */
  busy: boolean;
  onUse: () => void;
  /** The "On for DAEX Cloud" switch. */
  onSwitch: (next: boolean) => void;
  onRemove: () => void;
}) {
  return (
    <AccountCardFrame
      title={card.title}
      marked={card.inUse}
      dimTitle={!card.on}
      testId={`ade-cloud-sign-in-${card.key}`}
      dataset={{ "in-use": card.inUse ? "true" : undefined, place: "ade-cloud", off: card.on ? undefined : "true" }}
      badge={
        /* K1 / K3 / K2: in use, off, or the button that picks it. */
        card.inUse ? (
          <NoticeBadge tone="accent">In use on {BRAND.CLOUD_NAME}</NoticeBadge>
        ) : !card.on ? (
          <NoticeBadge tone="neutral">Off for {BRAND.CLOUD_NAME}</NoticeBadge>
        ) : (
          <button
            type="button"
            disabled={busy}
            aria-busy={busy || undefined}
            onClick={onUse}
            aria-label={`Use ${card.title} on ${BRAND.CLOUD_NAME}`}
            style={outlineButton({ height: 26, padding: "0 10px", fontSize: 12, flexShrink: 0 })}
          >
            Use on {BRAND.CLOUD_NAME}
          </button>
        )
      }
      menu={<CardOverflowMenu title={card.title} busy={busy} items={[{ label: "Remove", onSelect: onRemove, danger: true }]} />}
    >
      <div style={{ display: "flex", flexDirection: "column", gap: 2, minWidth: 0, opacity: card.on ? 1 : 0.7 }}>
        <span style={line}>{card.sourceLine}</span>
        {card.renewedLine ? <span style={line}>{card.renewedLine}</span> : null}
        {card.renewsNowLine ? <span style={{ ...line, color: COLORS.textSecondary }}>{card.renewsNowLine}</span> : null}
        {/* The sync no longer copies an expired copy to other computers: say so, and where to sign in again. */}
        {card.expiredLine ? <span style={{ ...line, color: COLORS.warning }}>{card.expiredLine}.</span> : null}
      </div>

      <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: "auto" }}>
        <span style={{ flex: 1, fontSize: 12, fontFamily: SANS_FONT, color: card.on ? COLORS.textSecondary : COLORS.textMuted }}>
          On for {BRAND.CLOUD_NAME}
        </span>
        <SettingsToggle checked={card.on} disabled={busy} label={`On for ${BRAND.CLOUD_NAME}: ${card.title}`} onChange={onSwitch} />
      </div>
    </AccountCardFrame>
  );
}
