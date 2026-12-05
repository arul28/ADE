import { Link } from "react-router-dom";
import { ArrowRight, Clapperboard, Laptop, Smartphone, Zap } from "lucide-react";
import { FREE_PLAN, PHONE_CREDITS_PER_MINUTE, PRICING_SIZES, formatCount } from "../../lib/cloudPricing";
import { cn } from "../../lib/cn";
import { MARKETING_FEATURES } from "../../lib/marketingAnalytics";
import { adPriceOf, usePricingView, type Machine, type PricingView } from "../../lib/pricingView";
import { AppleMark } from "../home/marks";
import { LINKS } from "../../lib/links";
import { BRAND } from "../../../../desktop/src/shared/brand";

const AMBER = "#fdba74";

/**
 * Each size once, then the iPhone: one panel, a column each (a row each on a
 * narrow screen), with the rate as the big number. Under Pricing v3 the rates
 * come from the visitor's view: the Mac joins when it is open to all, and with
 * ads each rate shows the ad price with the full price struck beside it.
 */
export function SizesStrip({ className, view }: { className?: string; view?: PricingView }) {
  const tiles: Tile[] = view?.v3 ? v3Tiles(view) : todayTiles();
  return (
    <div
      className={cn(
        "grid overflow-hidden rounded-[24px] border border-white/[0.08] bg-[#100e22] divide-y divide-white/[0.07] lg:divide-x lg:divide-y-0",
        tiles.length === 6 ? "lg:grid-cols-6" : tiles.length === 5 ? "lg:grid-cols-5" : "lg:grid-cols-4",
        className,
      )}
    >
      {tiles.map((tile) => (
        <div
          key={tile.id}
          className={cn(
            "grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 p-5 lg:grid-cols-1 lg:p-6",
            tile.phone && "bg-[linear-gradient(160deg,rgba(253,186,116,0.12),transparent_70%)]",
            tile.mac && "bg-[linear-gradient(160deg,rgba(196,181,253,0.12),transparent_70%)]",
          )}
        >
          <div className="col-start-1 row-start-1 flex flex-wrap items-center gap-x-2 gap-y-1">
            {tile.phone ? <Smartphone className="h-4 w-4" style={{ color: AMBER }} /> : null}
            {tile.mac ? <AppleMark className="h-4 w-4 text-[#c4b5fd]" /> : null}
            <span className="text-[16px] font-semibold text-white">{tile.name}</span>
          </div>
          <div className="col-start-2 row-span-2 row-start-1 self-center text-right lg:col-start-1 lg:row-span-1 lg:row-start-2 lg:mt-5 lg:text-left">
            {tile.struck != null ? (
              <s className="mr-2 font-display text-[22px] leading-none text-white/35 decoration-white/45 decoration-[1.5px] lg:text-[26px]">
                <span className="sr-only">Full price </span>
                {tile.struck}
              </s>
            ) : null}
            <span
              className={cn("font-display text-[34px] leading-none lg:text-[44px]", tile.rate === "Free" ? "text-[color:var(--color-lamp)]" : "text-white")}
              style={tile.phone ? { color: AMBER } : tile.mac ? { color: "#c4b5fd" } : undefined}
            >
              {tile.struck != null ? <span className="sr-only">With ads </span> : null}
              {tile.rate}
            </span>
            <span className="mt-1 block text-[13px] text-white/50">{tile.per}</span>
            {tile.note ? <span className="mt-1 block text-[12px] leading-[1.4] text-white/40">{tile.note}</span> : null}
          </div>
          <div className="col-start-1 row-start-2 mt-1 lg:row-start-3 lg:mt-5">
            <p className="text-[14px] text-white/80">{tile.spec}</p>
            <p className="text-[13px] text-white/45">{tile.use}</p>
          </div>
        </div>
      ))}
    </div>
  );
}

type Tile = { id: string; name: string; rate: string; struck?: string | null; per: string; note?: string; spec: string; use: string; phone: boolean; mac?: boolean };

function todayTiles(): Tile[] {
  return [
    ...PRICING_SIZES.map((size) => ({
      id: size.id,
      name: size.machine,
      rate: size.rate > 0 ? formatCount(size.rate) : "Free",
      per: size.rate > 0 ? `${size.rate === 1 ? "credit" : "credits"} an hour` : "on paid plans, or Free with ads",
      spec: `${size.cpu} CPUs, ${size.memoryGb} GB`,
      use: size.use,
      phone: false,
    })),
    { id: "iphone", name: "iOS Simulator", rate: formatCount(PHONE_CREDITS_PER_MINUTE), per: `${PHONE_CREDITS_PER_MINUTE === 1 ? "credit" : "credits"} a minute`, spec: "An iPhone in the cloud", use: "No Mac needed", phone: true },
  ];
}

/**
 * The words under a rate, in the app's price forms (`copy.md`): "credits an
 * hour with ads" beside the struck full price, "credits an hour · 8 with ads"
 * with no ads where there are ads, and only "credits an hour" elsewhere.
 */
function priceWords(view: PricingView, machine: Machine): string {
  const unit = `${machine.price.now === 1 ? "credit" : "credits"} a${machine.per === "hour" ? "n hour" : " minute"}`;
  if (!view.ads) return unit;
  if (view.withAds) return `${unit} with ads`;
  const ad = adPriceOf(machine.price.now, view.ads.discountPct);
  return ad === machine.price.now ? unit : `${unit} · ${formatCount(ad)} with ads`;
}

function v3Tiles(view: PricingView): Tile[] {
  const small = PRICING_SIZES.find((size) => size.rate === 0)!;
  const freeSmallRate = view.freeSmall.struck ?? view.freeSmall.now;
  const smallTile: Tile = {
    id: small.id,
    name: small.label,
    rate: "Free",
    per: view.freeSmallFree ? "on every plan" : view.ads ? "on paid plans, and on Free with ads" : "on paid plans",
    note: view.freeSmallFree ? undefined : `${formatCount(freeSmallRate)} credits an hour on Free${view.ads ? " with no ads" : ""}`,
    spec: `Linux, ${small.cpu} CPUs, ${small.memoryGb} GB`,
    use: small.use,
    phone: false,
  };
  return [
    smallTile,
    ...view.machines.map((machine) => ({
      id: machine.id,
      name: machine.kind === "linux" ? (PRICING_SIZES.find((size) => size.id === machine.id)?.label ?? machine.name) : machine.name,
      rate: formatCount(machine.price.now),
      struck: machine.price.struck != null ? formatCount(machine.price.struck) : null,
      per: priceWords(view, machine),
      spec: machine.kind === "linux" ? `Linux, ${machine.specs.replace(", Docker and Android", "")}` : machine.specs,
      use: machine.use,
      phone: machine.kind === "iphone",
      mac: machine.kind === "mac",
    })),
  ];
}

/** Home page: the DAEX Cloud iPhone card, combined right inside the Cloud bento grid. */
export function CloudIphoneBand({ className }: { className?: string }) {
  const view = usePricingView();
  const phone = view.machines.find((machine) => machine.kind === "iphone");
  const freeMinutes = phone ? view.timeOn(FREE_PLAN.hours, phone) : Math.floor(FREE_PLAN.hours / PHONE_CREDITS_PER_MINUTE);

  return (
    <div
      className={cn(
        "relative overflow-hidden rounded-[22px] border border-white/[0.11]",
        "bg-[linear-gradient(135deg,rgba(139,92,246,0.16)_0%,rgba(16,13,34,0.96)_48%,rgba(253,186,116,0.13)_100%)]",
        "shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]",
        className ?? "mt-3",
      )}
    >
      <div
        aria-hidden
        className="pointer-events-none absolute -right-24 -top-24 h-[340px] w-[340px] rounded-full opacity-55 blur-3xl"
        style={{ background: "radial-gradient(circle, rgba(253,186,116,0.22), rgba(139,92,246,0.12) 55%, transparent 72%)" }}
      />
      <div className="relative grid items-center gap-6 p-5 sm:p-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.18fr)] lg:gap-9">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold uppercase tracking-[0.08em]" style={{ color: AMBER }}>
              <Smartphone className="h-3.5 w-3.5" /> {BRAND.CLOUD_NAME} iPhone
            </span>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-[#fdba74]/25 bg-[#fdba74]/10 px-2.5 py-0.5 text-[12px] font-medium text-[#fde1bd]">
              <Zap className="h-3 w-3 text-[#fdba74]" />
              On-demand · auto-stops after 5 min idle
            </span>
          </div>

          <h3 className="mt-3 text-[clamp(22px,2.2vw,30px)] font-semibold leading-[1.15] tracking-[-0.025em] text-white">
            No Mac? Ship iPhone apps anyway.
          </h3>

          <p className="mt-3 text-[15px] leading-[1.6] text-white/65">
            Agents spin up a real cloud iOS simulator only while they build, tap, and verify—then shut it right down. You pay only while it runs, and it stops itself after five minutes without input, so even Free's{" "}
            <span className="font-medium text-white">{formatCount(freeMinutes)} monthly minutes</span>{" "}
            stretch across dozens of full verification runs.
          </p>

          <ul className="mt-5 flex flex-col gap-2.5 text-[14px] text-white/78">
            {[
              { icon: <Zap className="h-4 w-4" />, text: "Billed only while the simulator runs—it stops itself after five idle minutes" },
              { icon: <Laptop className="h-4 w-4" />, text: "Build & test iOS apps from Windows, Linux, web, or your phone" },
              { icon: <Clapperboard className="h-4 w-4" />, text: "Live interactive stream beside the chat, with video proof of each run" },
            ].map((point) => (
              <li key={point.text} className="flex items-start gap-2.5">
                <span className="mt-0.5 shrink-0" style={{ color: AMBER }}>{point.icon}</span>
                <span>{point.text}</span>
              </li>
            ))}
          </ul>

          <div className="mt-5 flex flex-wrap items-center gap-x-6 gap-y-2">
            <a
              href={`${LINKS.docs}/tools/ios-simulator`}
              target="_blank"
              rel="noreferrer"
              className="focus-ring group inline-flex items-center gap-1.5 rounded-md text-[14.5px] font-medium"
              style={{ color: AMBER }}
            >
              How the cloud iPhone works
              <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" />
            </a>
            <Link
              to="/pricing"
              data-ade-analytics-feature={MARKETING_FEATURES.VIEW_PRICING}
              className="focus-ring inline-flex items-center gap-1 rounded-md text-[14px] text-white/60 transition-colors hover:text-white"
            >
              Included on Free ({formatCount(freeMinutes)} min/mo)
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </div>
        </div>

        <div className="relative">
          <div className="overflow-hidden rounded-[14px] border border-white/[0.12] bg-[#0b0b12] shadow-[0_24px_64px_-16px_rgba(0,0,0,0.85),0_0_48px_-12px_rgba(253,186,116,0.18)]">
            <img
              src="/images/home/cloud-iphone-live.webp"
              alt={`An agent chat in ${BRAND.NAME} running and checking an app live on the ${BRAND.CLOUD_NAME} iPhone simulator beside it`}
              width={1600}
              height={1120}
              loading="lazy"
              decoding="async"
              className="block h-auto w-full"
            />
          </div>
        </div>
      </div>
    </div>
  );
}
