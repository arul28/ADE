import { Link } from "react-router-dom";
import { ArrowRight } from "lucide-react";
import { UNIT } from "../../lib/cloudPricing";
import { MARKETING_FEATURES, MARKETING_SCREENS } from "../../lib/marketingAnalytics";
import { CloudLockup } from "../cloud/CloudMark";
import { CloudIphoneBand } from "../cloud/CloudIphone";
import { AdsControl } from "../cloud/AdsControl";
import { usePricingView } from "../../lib/pricingView";
import { CloudCharts, CloudSources, smallOfferSentence } from "./CloudCharts";

/**
 * DAEX Cloud on the home page, right under the hero. Combines the tabbed
 * competitor benchmarks, the machine lineup + "No cloud at all" list, and the
 * DAEX Cloud iPhone spotlight into one tight bento block so visitors get the
 * full cloud story without scrolling past two tall screens before features.
 */
export function CloudSection() {
  const view = usePricingView();
  return (
    <section id="ade-cloud" aria-labelledby="ade-cloud-title" className="relative scroll-mt-16 overflow-hidden">
      <div
        aria-hidden
        className="pointer-events-none absolute inset-x-0 top-0 h-[440px]"
        style={{ background: "radial-gradient(60% 100% at 50% 0%, rgba(124,58,237,0.16), transparent 70%)" }}
      />
      <div className="relative mx-auto max-w-[1180px] px-5 pb-[clamp(28px,3.5vw,48px)] pt-[clamp(56px,6.5vw,92px)] sm:px-8">
        <div className="flex flex-col gap-5 lg:flex-row lg:items-end lg:justify-between">
          <div>
            <CloudLockup className="text-[15px] text-white/80" markClassName="h-5" />
            <h2 id="ade-cloud-title" className="mt-4 font-display text-white" style={{ fontSize: "clamp(28px, 3.2vw, 44px)", lineHeight: 1.08 }}>
              Cloud computers for your agents.
              <br className="hidden md:block" />{" "}
              <span className="text-white/45">{view.v3 ? smallOfferSentence(view) : UNIT.smallUnlimited}</span>
            </h2>
          </div>

          {view.ads ? <AdsControl view={view} screen={MARKETING_SCREENS.HOME} align="start" className="lg:items-end lg:text-right" /> : null}
        </div>

        <CloudCharts className="mt-7" />
        <CloudIphoneBand className="mt-3" />

        <div className="mt-4 flex flex-wrap items-start justify-between gap-x-8 gap-y-2">
          <CloudSources />
          <Link
            to="/pricing"
            data-ade-analytics-feature={MARKETING_FEATURES.VIEW_PRICING}
            className="focus-ring inline-flex items-center gap-1.5 rounded text-[14.5px] font-medium text-white/80 transition-colors hover:text-white"
          >
            Plans and pricing <ArrowRight className="h-4 w-4" />
          </Link>
        </div>
      </div>
    </section>
  );
}
