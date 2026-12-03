import { useCallback, type ReactNode } from "react";
import { useAppStore } from "../../../state/appStore";
import { ADE_TIPS, runTipAction, tipActionAvailable } from "../../../onboarding/adeTips";
import { markTipTried } from "../../../onboarding/situationalSuggestions";
import { useGoTo } from "../../onboarding/spotlight/useGoTo";
import "./whatsNewFeature.css";

/** Every picture is drawn at this size, so pages never differ in weight or jump. */
const PICTURE_WIDTH = 1600;
const PICTURE_HEIGHT = 1120;

/**
 * One "What's new" feature: where it lives, a headline, one sentence, and one
 * picture made of large pieces of the real app. The picture is the hero; the
 * words stay short. An optional button runs an ADE Tips action, so it goes to
 * the real place and points at it.
 */
export type WhatsNewFeatureProps = {
  close: () => void;
  /** Where the feature lives: its mark and name. */
  place: { icon: ReactNode; name: string };
  headline: string;
  sentence: string;
  picture: { src: string; alt: string };
  /** An ADE Tips entry whose action the button runs, and the button's label. */
  action?: { tipId: string; label: string };
};

export function WhatsNewFeature({ close, place, headline, sentence, picture, action }: WhatsNewFeatureProps) {
  const goTo = useGoTo();
  const hasProject = useAppStore((state) => state.project != null);
  const tip = action ? ADE_TIPS.find((entry) => entry.id === action.tipId) : undefined;
  const canRun = Boolean(tip?.action && tipActionAvailable(tip.action));
  const run = useCallback(() => {
    if (!tip?.action) return;
    close();
    markTipTried(tip.id);
    runTipAction(tip.action, goTo, hasProject);
  }, [close, goTo, hasProject, tip]);

  return (
    <article className="ade-wnf">
      <div className="ade-wnf-text">
        <p className="ade-wnf-place">
          <span className="ade-wnf-place-mark" aria-hidden>{place.icon}</span>
          {place.name}
        </p>
        <h2 className="ade-wnf-headline">{headline}</h2>
        <p className="ade-wnf-sentence">{sentence}</p>
        {action && canRun ? (
          <button type="button" className="kit-btn ade-wnf-action" onClick={run}>
            {action.label}
          </button>
        ) : null}
      </div>
      <figure className="ade-wnf-media">
        <img
          className="ade-wnf-plate"
          src={picture.src}
          width={PICTURE_WIDTH}
          height={PICTURE_HEIGHT}
          alt={picture.alt}
          decoding="async"
          draggable={false}
        />
      </figure>
    </article>
  );
}
