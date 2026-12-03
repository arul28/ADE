import { useCallback, useEffect, useId, useRef, useState } from "react";
import { LockSimple } from "@phosphor-icons/react";
import { openAdeTips } from "../tips/AdeTipsDialog";
import { FLOATS_OVER_BROWSER_PROPS, modalOpen } from "../../ui/overlayState";
import { CloudLogo } from "../../remoteTargets/cloudBrand";
import { ProviderLogo } from "../../shared/ProviderLogos";
import { ADE_FREE_MODELS } from "../../../../shared/adeFreeModels";
import { BRAND } from "../../../../shared/brand";
import { anchorRadius, followAnchor, isAnchorVisible, prefersReducedMotion, readFrame, translate } from "./anchorGeometry";
import { UnlockButtons } from "./TourCloudOffer";
import type { TourCursorMotion } from "./tourCursor";
import { TOUR_CARD_COUNT } from "./onboardingTourSteps";
import { watchTourDom } from "./tourWatch";
import { useFreeOffers } from "./useFreeOffers";

/**
 * The tour's last card: what the person gets from DAEX itself (Free Models, a
 * DAEX Cloud computer, the cloud iPhone), the one step that unlocks it when
 * the account can't use it yet, and the ADE cursor resting on the ringed help
 * button, where ADE Tips is. Closing records the tour as done, so it shows
 * once. Waits while a dialog is open.
 */

const HELP_BUTTON_SELECTOR = '[aria-label="Help menu"]';
const RING_PAD = 5;

function findHelpButton(): HTMLElement | null {
  for (const node of document.querySelectorAll<HTMLElement>(HELP_BUTTON_SELECTOR)) {
    if (isAnchorVisible(node)) return node;
  }
  return null;
}

/** The ring on the help button and the words beside it. Follows the button by style writes. */
function HelpRing({ button }: { button: HTMLElement }) {
  const ringRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const layout = () => {
      const ring = ringRef.current;
      if (!ring) return;
      const frame = readFrame(button);
      ring.style.width = `${frame.width + RING_PAD * 2}px`;
      ring.style.height = `${frame.height + RING_PAD * 2}px`;
      ring.style.transform = translate(frame.left - RING_PAD, frame.top - RING_PAD);
    };
    layout();
    const follow = followAnchor(button, layout, { fallbackMs: 1_500, observe: [] });
    return () => follow.dispose();
  }, [button]);
  return (
    <div
      ref={ringRef}
      className="ade-tour-ring"
      data-kind="do"
      data-pulse={prefersReducedMotion() ? undefined : "true"}
      aria-hidden
      style={{ borderRadius: anchorRadius(button) + RING_PAD }}
    >
      <span className="ade-tour-ring-label">{BRAND.NAME} Tips are here</span>
    </div>
  );
}

export function TourFinishCard({
  cursor,
  onReplay,
  onDone,
}: {
  cursor: TourCursorMotion;
  onReplay: () => void;
  onDone: () => void;
}) {
  const titleId = useId();
  const [blocked, setBlocked] = useState(modalOpen);
  const [helpButton, setHelpButton] = useState<HTMLElement | null>(null);
  const doneRef = useRef<HTMLButtonElement | null>(null);
  const offers = useFreeOffers();

  useEffect(() => {
    const watch = watchTourDom(() => {
      setBlocked(modalOpen());
      setHelpButton((current) => (current && isAnchorVisible(current) ? current : findHelpButton()));
    }, { minIntervalMs: 400 });
    return () => watch.dispose();
  }, []);

  // The cursor glides to the help button and rests there; without one on
  // screen it steps aside.
  useEffect(() => {
    if (blocked || !helpButton) {
      cursor.hide();
      return;
    }
    const frame = readFrame(helpButton);
    cursor.glideTo(
      { x: frame.left + frame.width / 2, y: frame.top + frame.height / 2 },
      { reduced: prefersReducedMotion(), press: false, viewport: { x: frame.vw, y: frame.vh } },
      () => undefined,
    );
  }, [blocked, cursor, helpButton]);

  useEffect(() => {
    if (blocked) return undefined;
    if (!document.activeElement || document.activeElement === document.body) {
      doneRef.current?.focus({ preventScroll: true });
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onDone();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [blocked, onDone]);

  const openTips = useCallback(() => {
    onDone();
    openAdeTips();
  }, [onDone]);

  if (blocked) return null;
  const { cloudCredits, freeModels, freeModelsLocked, iphone, locked, paid } = offers;
  return (
    <>
      {helpButton ? <HelpRing button={helpButton} /> : null}
      <div className="ade-tour-finish-wrap">
        <section className="kit-card ade-tour-card ade-tour-finish" data-float="true" {...FLOATS_OVER_BROWSER_PROPS} aria-labelledby={titleId}>
          <div className="ade-tour-card-top">
            <span className="ade-tour-count">{TOUR_CARD_COUNT} of {TOUR_CARD_COUNT}</span>
            <button type="button" className="ade-tour-skip" onClick={onReplay}>
              Start the tour over
            </button>
          </div>
          <h2 id={titleId} className="ade-tour-finish-title">
            {paid ? "Included with your plan" : `Free with ${BRAND.NAME}`}
          </h2>
          <ul className="ade-tour-offers">
            {freeModels ? (
              <li data-locked={freeModelsLocked ? "true" : undefined}>
                <span className="ade-tour-offer-art" data-art="models" aria-hidden>
                  {ADE_FREE_MODELS.slice(0, 2).map((model) => (
                    <span key={model.id} className="ade-tour-offer-chip">
                      <ProviderLogo family={model.alias.startsWith("glm") ? "zai" : model.alias.split("-")[0] ?? ""} size={14} />
                      {model.displayName}
                    </span>
                  ))}
                </span>
                <b>
                  {BRAND.NAME} Free Models
                  {freeModelsLocked ? <LockSimple size={11} weight="fill" aria-label="Locked" /> : null}
                </b>
                <span>Chat with an agent for free. No subscription needed, because ads pay for it.</span>
              </li>
            ) : null}
            <li data-locked={locked ? "true" : undefined}>
              <span className="ade-tour-offer-art" data-art="cloud" aria-hidden>
                <CloudLogo size={52} glow />
              </span>
              <b>
                {BRAND.CLOUD_NAME}
                {locked ? <LockSimple size={11} weight="fill" aria-label="Locked" /> : null}
              </b>
              <span>A computer for your agents that stays awake while yours sleeps.{cloudCredits ? ` ${cloudCredits}.` : ""}</span>
            </li>
            {iphone ? (
              <li data-locked={locked ? "true" : undefined}>
                <span className="ade-tour-offer-art" data-art="iphone" aria-hidden>
                  <span className="ade-tour-iphone">
                    <i /><i /><i /><i /><i /><i /><i /><i /><i />
                  </span>
                </span>
                <b>
                  Cloud iPhone
                  {locked ? <LockSimple size={11} weight="fill" aria-label="Locked" /> : null}
                </b>
                <span>Run your iOS app and tap through it. You don't need a Mac.</span>
              </li>
            ) : null}
          </ul>
          {locked ? (
            <div className="ade-tour-unlock">
              <span>{locked.line}</span>
              <UnlockButtons actions={locked.actions} before={onDone} />
            </div>
          ) : null}
          <div className="ade-tour-finish-actions">
            <p>There's a lot more. The ? button has a tip for every feature.</p>
            <button type="button" className="kit-btn kit-btn-ghost" onClick={openTips}>
              Open {BRAND.NAME} Tips
            </button>
            <button ref={doneRef} type="button" className="kit-btn kit-btn-primary" onClick={onDone}>
              Start building
            </button>
          </div>
        </section>
      </div>
    </>
  );
}
