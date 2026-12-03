import { LockSimple } from "@phosphor-icons/react";
import { BRAND } from "../../../../shared/brand";
import { CloudLogo } from "../../remoteTargets/cloudBrand";
import type { NoticeAction } from "../../ui/notice";
import { useFreeOffers } from "./useFreeOffers";

/** The actions that unlock DAEX Cloud's free credits, as the tour's small buttons. */
export function UnlockButtons({ actions, before }: { actions: readonly NoticeAction[]; before?: () => void }) {
  return (
    <>
      {actions.map((action, index) => (
        <button
          key={String(action.label)}
          type="button"
          className={index === 0 ? "kit-btn kit-btn-primary" : "kit-btn kit-btn-ghost"}
          data-size="sm"
          disabled={action.busy}
          onClick={() => {
            before?.();
            void action.onClick?.();
          }}
        >
          {action.label}
        </button>
      ))}
    </>
  );
}

/** "Where it runs": DAEX Cloud on its own line, with what the account gets there or how to get it. */
export function TourCloudOffer() {
  const { cloudCredits, locked } = useFreeOffers();
  return (
    <div className="ade-tour-cloud" data-locked={locked ? "true" : undefined}>
      <span className="ade-tour-cloud-mark">
        <CloudLogo size={17} />
        {locked ? <LockSimple size={9} weight="fill" aria-label="Locked" /> : null}
      </span>
      <span className="ade-tour-cloud-text">
        <b>{BRAND.CLOUD_NAME}</b>
        <span>{locked?.line ?? (cloudCredits ? `You have ${cloudCredits}.` : "A computer of its own for each new lane.")}</span>
      </span>
      {locked?.actions.length ? (
        <span className="ade-tour-cloud-actions">
          <UnlockButtons actions={locked.actions} />
        </span>
      ) : null}
    </div>
  );
}
