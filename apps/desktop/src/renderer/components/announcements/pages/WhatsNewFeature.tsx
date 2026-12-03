import { useCallback, useEffect, useRef, type CSSProperties, type ReactNode } from "react";
import { useAppStore } from "../../../state/appStore";
import { useAppearanceStore } from "../../../state/appearanceStore";
import { usePrefersReducedMotion } from "../../../hooks/usePrefersReducedMotion";
import { useWindowInFront } from "../../../hooks/useWindowInFront";
import { ADE_TIPS, runTipAction, tipActionAvailable } from "../../../onboarding/adeTips";
import { markTipTried } from "../../../onboarding/situationalSuggestions";
import { useGoTo } from "../../onboarding/spotlight/useGoTo";
import "./whatsNewFeature.css";

/** The size of a picture that does not give its own. */
const PICTURE_WIDTH = 1600;
const PICTURE_HEIGHT = 1120;

/**
 * One "What's new" feature: where it lives, a headline, one sentence, and a
 * screen recording or one picture of the real app. The picture is the hero; the
 * words stay short. An optional button runs an ADE Tips action, so it goes to
 * the real place and points at it.
 */
/** A looping screen recording; `still` is its poster and what reduce motion shows. */
type Recording = { video: string; still: string; width: number; height: number; alt: string };
type Picture = { src: string; width?: number; height?: number; alt: string };

export type WhatsNewFeatureProps = {
  close: () => void;
  /** Where the feature lives: its mark and name. */
  place: { icon: ReactNode; name: string };
  headline: string;
  sentence: string;
  /** An ADE Tips entry whose action the button runs, and the button's label. */
  action?: { tipId: string; label: string };
} & ({ picture: Picture; recording?: never } | { recording: Recording; picture?: never });

export function WhatsNewFeature({ close, place, headline, sentence, picture, recording, action }: WhatsNewFeatureProps) {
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
        {recording ? (
          <RecordingPlate recording={recording} />
        ) : (
          <PicturePlate {...picture} />
        )}
      </figure>
    </article>
  );
}

function plateRatio(width: number, height: number): CSSProperties {
  return { "--wnf-ratio": width / height } as CSSProperties;
}

function PicturePlate({ src, alt, width = PICTURE_WIDTH, height = PICTURE_HEIGHT }: Picture) {
  return (
    <img
      className="ade-wnf-plate"
      style={plateRatio(width, height)}
      src={src}
      width={width}
      height={height}
      alt={alt}
      decoding="async"
      draggable={false}
    />
  );
}

/** Plays while the window is in front; behind other windows it holds its frame. */
function RecordingPlate({ recording }: { recording: Recording }) {
  // DAEX's Reduce motion setting or the system's; either one, changed while the page is open, takes effect.
  const appReduceMotion = useAppearanceStore((state) => state.interfacePreferences.reduceMotion);
  const systemReduceMotion = usePrefersReducedMotion();
  const reduceMotion = appReduceMotion || systemReduceMotion;
  const inFront = useWindowInFront();
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const video = ref.current;
    if (!video) return;
    if (inFront) void video.play().catch(() => undefined);
    else video.pause();
  }, [inFront, reduceMotion]);
  const { video, still, width, height, alt } = recording;
  if (reduceMotion) return <PicturePlate src={still} width={width} height={height} alt={alt} />;
  return (
    <video
      ref={ref}
      className="ade-wnf-plate"
      style={plateRatio(width, height)}
      src={video}
      poster={still}
      width={width}
      height={height}
      aria-label={alt}
      loop
      muted
      playsInline
      preload="auto"
    />
  );
}
