import { GearSix, Gift } from "@phosphor-icons/react";
import {
  cloudAccountComputers,
  cloudCatalogOf,
  cloudEarnedHoursOf,
  cloudHoursLeftMilli,
  cloudPlanLabelOf,
  cloudReferralOf,
  cloudSmallUsesHours,
  formatCloudDate,
  type CloudAccountState,
} from "../../../shared/adeCloud";
import { cloudUnitWords } from "../../../shared/cloudUnitWords";
import { navigateToAppTarget } from "../../lib/openExternal";
import { CloudMark } from "../remoteTargets/cloudBrand";
import { cn } from "../ui/cn";
import { USAGE_NUMERIC_CLASS, USAGE_TEXT, usageLeftLevel, usageLeftLevelColor } from "./usageDesign";
import { BRAND } from "../../../shared/brand";

/**
 * ADE Cloud's meter, the first one in the header's usage control: the credits
 * work can still use (the plan's left plus earned ones) against this
 * period's. The account comes from `state/cloudAccountStore.ts`.
 *
 * Account level, so no pin. Only an account ADE Cloud lets in sees it.
 */

const RING_SIZE = 22;
const RING_STROKE = 1.5;
const CLOUD_RING_COLOR = "var(--adec-400)";
/** The meter's fill while there's plenty left: the dashboard's dusk gradient. */
const BRAND_FILL = "linear-gradient(90deg, var(--adec-500), var(--adec-rose))";

/**
 * Hours left now and the period's total, both counting earned hours: the
 * plan's included hours plus the earned hours there were at the period's
 * start (left now plus used this period), so the total holds still while
 * earned hours are used.
 */
function hoursOf(state: CloudAccountState): { leftMilli: number; totalMilli: number; earnedMilli: number } {
  const earned = cloudEarnedHoursOf(state);
  return {
    leftMilli: cloudHoursLeftMilli(state),
    totalMilli: Math.max(0, state.hours.includedMilli) + earned.leftMilli + earned.usedThisPeriodMilli,
    earnedMilli: earned.leftMilli,
  };
}

function hoursLeftPct(state: CloudAccountState): number {
  const { leftMilli, totalMilli } = hoursOf(state);
  return totalMilli > 0 ? (leftMilli / totalMilli) * 100 : 0;
}

/** "ADE Cloud 43.8 of 100 credits left" for the control's title. */
export function headerCloudTitle(state: CloudAccountState): string {
  const { leftMilli, totalMilli } = hoursOf(state);
  const words = cloudUnitWords(state);
  return `${BRAND.CLOUD_NAME} ${words.num(leftMilli)} of ${words.num(totalMilli)} credits left`;
}

/** The ring: credits left in ADE Cloud's violet, amber at 20% left, red at 5%; the pale arc is what's used. */
export function HeaderCloudRing({ state }: { state: CloudAccountState }) {
  const left = Math.max(0, Math.min(100, Math.round(hoursLeftPct(state))));
  const color = usageLeftLevelColor(usageLeftLevel(left), CLOUD_RING_COLOR);
  const used = 100 - left;
  const center = RING_SIZE / 2;
  const radius = (RING_SIZE - RING_STROKE) / 2;
  const circumference = 2 * Math.PI * radius;
  const usedDash = (used / 100) * circumference;
  const unshaded = `color-mix(in srgb, ${color} 12%, var(--color-fg))`;
  return (
    <span
      className="relative inline-flex shrink-0 items-center justify-center"
      style={{ width: RING_SIZE, height: RING_SIZE }}
      title={headerCloudTitle(state)}
      data-usage-provider="ade-cloud"
      data-usage-left={String(left)}
    >
      <svg width={RING_SIZE} height={RING_SIZE} viewBox={`0 0 ${RING_SIZE} ${RING_SIZE}`} aria-hidden="true">
        <circle cx={center} cy={center} r={radius} fill="none" stroke={color} strokeWidth={RING_STROKE} />
        {used > 0 ? (
          <circle
            cx={center}
            cy={center}
            r={radius}
            fill="none"
            stroke={unshaded}
            strokeOpacity={0.35}
            strokeWidth={RING_STROKE}
            strokeDasharray={used >= 100 ? undefined : `${usedDash} ${circumference - usedDash}`}
            transform={`rotate(-90 ${center} ${center})`}
          />
        ) : null}
      </svg>
      <span className="absolute inset-0 flex items-center justify-center" aria-hidden="true">
        <CloudMark size={13} brand bold />
      </span>
    </span>
  );
}

/** The popover's signature top strip: dusk-tinted credits headroom, reset date, computers, and quick actions. */
export function HeaderCloudPanel({ state, onNavigate }: { state: CloudAccountState; onNavigate: () => void }) {
  const pct = hoursLeftPct(state);
  const hours = hoursOf(state);
  const words = cloudUnitWords(state);
  const computers = cloudAccountComputers(state);
  // Free with sponsored cards off (the server's rule on): Small uses credits too.
  const smallUsesHours = cloudSmallUsesHours(cloudCatalogOf(state));
  // The invite action shows only with a referral; with no rewards left there is nothing to invite to.
  const canInvite = (cloudReferralOf(state)?.rewardsLeft ?? 0) > 0;
  const open = (anchor?: string) => {
    onNavigate();
    navigateToAppTarget({ kind: "settings", tab: "ade-cloud", ...(anchor ? { anchor } : {}) });
  };
  const metaParts = [
    `${computers.total}/${computers.limit} computers`,
    `${state.computers.awake} awake`,
    smallUsesHours ? `Small uses ${words.noun}` : "Small unlimited",
    ...(hours.earnedMilli > 0 ? [`+${words.short(hours.earnedMilli)} earned`] : []),
    ...(state.extraHours.available ? [`${words.extra} ${state.extraHours.enabled ? "on" : "off"}`] : []),
  ];
  const level = usageLeftLevel(pct);
  return (
    <section className="usage-cloud-deck" aria-label={BRAND.CLOUD_NAME}>
      <div className="usage-cloud-head">
        <CloudMark size={15} brand bold />
        <span className={cn("font-semibold text-fg", USAGE_TEXT.body)}>{BRAND.CLOUD_NAME}</span>
        <span className="adec-plan-word">{cloudPlanLabelOf(state, cloudCatalogOf(state))}</span>
        <span className="usage-cloud-actions">
          {canInvite ? (
            <button
              type="button"
              onClick={() => open("cloud-invite")}
              aria-label={`Invite friends, get ${words.noun}`}
              title={`Invite friends, get ${words.noun}`}
            >
              <Gift size={13} weight="regular" />
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => open()}
            aria-label={`Open ${BRAND.CLOUD_NAME} settings`}
            title={`Open ${BRAND.CLOUD_NAME}`}
          >
            <GearSix size={13} weight="regular" />
          </button>
        </span>
      </div>
      <div className="usage-cloud-metric">
        <span className={cn("usage-cloud-hero-num", USAGE_NUMERIC_CLASS)}>
          {words.num(hours.leftMilli)}
          <span className="usage-cloud-hero-total">{` / ${words.num(hours.totalMilli)} ${words.noun} left`}</span>
        </span>
        <span className={cn("text-muted-fg", USAGE_TEXT.micro)}>
          {state.billing.cancelAtPeriodEnd ? "Ends" : "Resets"} {formatCloudDate(state.billing.periodEnd)}
        </span>
      </div>
      <div className="kit-meter usage-cloud-meter" data-level={level}>
        <span style={{ width: `${Math.max(0, Math.min(100, pct))}%`, background: level == null ? BRAND_FILL : undefined }} />
      </div>
      <div className={cn("truncate text-muted-fg", USAGE_TEXT.micro)} title={metaParts.join(" · ")}>
        {metaParts.join(" · ")}
      </div>
    </section>
  );
}
