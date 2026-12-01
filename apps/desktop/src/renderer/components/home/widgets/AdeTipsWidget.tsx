import { useMemo, useState, type CSSProperties } from "react";
import { CaretLeft, CaretRight, Lightbulb } from "@phosphor-icons/react";
import { WelcomeCardHead } from "../../projects/ProjectWelcomeSidePanels";
import { useAppStore } from "../../../state/appStore";
import { adeTipGroup, machineTipOrder, runTipAction, tipActionAvailable, tipIndexForDay } from "../../../onboarding/adeTips";
import { markTipTried } from "../../../onboarding/situationalSuggestions";
import { useFoundFeatures } from "../../../onboarding/foundFeatures";
import { isFoundFeatureId } from "../../../../shared/foundFeatures";
import { openAdeTips } from "../../onboarding/tips/AdeTipsDialog";
import { useGoTo } from "../../onboarding/spotlight/useGoTo";
import { AdeTourCursorArt } from "../../onboarding/tour/AdeTourCursorArt";
import { useWidgetPreview } from "../HomeWidgetGrid";
import type { HomeWidgetProps } from "../homeWidgetRegistry";
import { useLocalDayStart } from "./widgetHooks";
import "../homeWidgets.css";
import "../../onboarding/tips/adeTips.css";
import { BRAND } from "../../../../shared/brand";

/**
 * One ADE tip at a time, of those not already used (found features). Today's tip is picked from the date in this
 * computer's own random order (`machineTipOrder`), so it holds all day,
 * changes tomorrow and differs between machines; the arrows step through the rest. "All tips" opens
 * the ADE Tips dialog on the tip showing here. No reads and no timers of its
 * own beyond the day turning over.
 */
export default function AdeTipsWidget({ item }: HomeWidgetProps) {
  const goTo = useGoTo();
  const preview = useWidgetPreview();
  const hasProject = useAppStore((state) => state.project != null);
  const dayStart = useLocalDayStart();
  const [step, setStep] = useState(0);

  const found = useFoundFeatures();
  // Features already used are not news: the widget steps through the rest (all of them once every one is found).
  const order = useMemo(() => {
    const all = machineTipOrder();
    const left = all.filter((tip) => !isFoundFeatureId(tip.id) || found[tip.id] === undefined);
    return left.length ? left : all;
  }, [found]);
  const count = order.length;
  const index = (((tipIndexForDay(dayStart, count) + step) % count) + count) % count;
  const tip = order[index]!;
  const TipIcon = tip.icon;
  const canTry = !preview && tipActionAvailable(tip.action);
  const group = adeTipGroup(tip.group);

  return (
    <section
      className="kit-card ade-home-card ade-tipw"
      aria-label={`${BRAND.NAME} Tips`}
      data-size={item.size}
      style={{ "--tips-hue": group.hue } as CSSProperties}
    >
      <WelcomeCardHead icon={Lightbulb} title={`${BRAND.NAME} Tips`} action={preview ? null : { label: "All tips", onClick: () => openAdeTips(tip.id) }} />
      <div className="kit-card-body ade-tipw-body">
        <div className="ade-tipw-tip" aria-live="polite">
          <span className="ade-tipw-glyph" aria-hidden><TipIcon size={18} weight="duotone" /></span>
          <div className="ade-tipw-text">
            <span className="kit-eyebrow">{group.label}</span>
            <span className="ade-tipw-title">{tip.title}</span>
            <span className="ade-tipw-sentence" title={tip.sentence}>{tip.sentence}</span>
          </div>
        </div>
        <div className="ade-tipw-foot">
          {canTry && tip.action ? (
            <button type="button" className="kit-btn" data-size="sm" onClick={() => {
              markTipTried(tip.id);
              runTipAction(tip.action!, goTo, hasProject);
            }}>
              <span className="ade-tips-try-cursor" aria-hidden><AdeTourCursorArt /></span>
              Try it
            </button>
          ) : null}
          <div className="ade-tipw-nav">
            <button type="button" className="kit-icon-btn" aria-label="Previous tip" title="Previous tip" disabled={preview} onClick={() => setStep((value) => value - 1)}>
              <CaretLeft size={12} weight="bold" />
            </button>
            <span className="kit-num" aria-label={`Tip ${index + 1} of ${count}`}>{index + 1} / {count}</span>
            <button type="button" className="kit-icon-btn" aria-label="Next tip" title="Next tip" disabled={preview} onClick={() => setStep((value) => value + 1)}>
              <CaretRight size={12} weight="bold" />
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}
