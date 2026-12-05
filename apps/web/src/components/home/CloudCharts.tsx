import { Fragment, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { ArrowRight, Smartphone } from "lucide-react";
import { ADE_MEDIUM, ADE_SMALL, CAPY_CHECKED_ON, CHECKED_ON, NO_CLOUD, RIVALS, adeMediumMonthly, adeSmallMonthly } from "../../lib/cloudCompetitors";
import { CLOUD_SMALL_FAIR_USE_SENTENCE, FREE_PLAN, PRICING_PLANS, UNIT, cloudComputersPhrase, formatCount, formatUsd } from "../../lib/cloudPricing";
import { cn } from "../../lib/cn";
import { MARKETING_FEATURES } from "../../lib/marketingAnalytics";
import { usePricingView, type PricingView } from "../../lib/pricingView";
import { AppleMark, LinuxMark } from "./marks";
import { BRAND } from "../../../../desktop/src/shared/brand";

/*
 * DAEX Cloud against the other agent apps that sell a cloud computer:
 * one tabbed benchmark card (price per hour, monthly bill, free hours) beside
 * a compact card for apps with no cloud at all + DAEX Cloud's machine lineup.
 * Keeping all three benchmarks in tabs cuts the section height in half so the
 * visitor reaches product features sooner. Numbers come from `lib/cloudCompetitors.ts`.
 */

const ADE_LOGO = "/images/home/ade-icon.png";
const panel = "rounded-[20px] border border-white/[0.08] bg-[#0f0e16]";

type BenchmarkTab = "per-hour" | "monthly" | "free-hours";

const BENCHMARK_TABS: ReadonlyArray<{ id: BenchmarkTab; label: string }> = [
  { id: "per-hour", label: "Price per hour" },
  { id: "monthly", label: "Monthly bill" },
  { id: "free-hours", label: "Free hours" },
];

export function CloudCharts({ className }: { className?: string }) {
  const view = usePricingView();
  return (
    <div className={cn("grid gap-3 lg:grid-cols-12", className)}>
      <TabbedBenchmarkCard className="lg:col-span-8" view={view} />
      <NoCloudAndLineupCard className="lg:col-span-4" view={view} />
    </div>
  );
}

/**
 * Stored hours one Medium hour uses at the price now and at the full price,
 * and one Small hour on Free (Pricing v3 with no ads; 0 otherwise).
 */
function adeRates(view: PricingView): { medium: number; mediumFull: number; freeSmall: number; freeSmallFull: number } {
  const medium = view.machines.find((machine) => machine.id === "medium")!;
  const scale = medium.price.now / medium.storedRate;
  return {
    medium: medium.storedRate,
    mediumFull: (medium.price.struck ?? medium.price.now) / scale,
    freeSmall: view.v3 ? view.freeSmallStoredRate : 0,
    freeSmallFull: view.v3 ? (view.freeSmall.struck ?? view.freeSmall.now) / scale : 0,
  };
}

/** " · with ads" on a DAEX bar that shows the ad price, so a screenshot of the chart is honest on its own. */
const withAdsTag = (view: PricingView): string => (view.withAds ? " · with ads" : "");

/** Where every competitor number comes from; it closes the DAEX Cloud section. */
export function CloudSources({ className }: { className?: string }) {
  const view = usePricingView();
  return (
    <details className={cn("group max-w-[82ch] text-[13px] leading-relaxed text-white/45", className)}>
      <summary className="focus-ring inline-flex cursor-pointer list-none items-center gap-1 rounded text-white/55 hover:text-white/80 [&::-webkit-details-marker]:hidden">
        Sources <span className="transition-transform group-open:rotate-90">›</span>
      </summary>
      <p className="mt-2">
        Prices from each vendor's own pricing page on {CHECKED_ON}, except Capy's on {CAPY_CHECKED_ON}, for the computer only;
        model use is extra, except that Capy's plans include some model usage and its credits pay for tokens. Values marked ≈ are our
        arithmetic from that page. Free hours count only hours that come back every month, so one-time credits (Replicas, Superconductor)
        count as none. Apps with a cloud but no published price are left out. {BRAND.CLOUD_NAME}: {view.v3 ? smallOfferSentence(view) : UNIT.smallUnlimited}{view.withAds ? ` Its bars marked "with ads" show the ad price, with the full price struck through.` : ""} Each plan has a
        number of cloud computers ({FREE_PLAN.name} has {cloudComputersPhrase(FREE_PLAN.computerLimit)}). {CLOUD_SMALL_FAIR_USE_SENTENCE} Apps from{" "}
        <a href="https://ademark.dev" target="_blank" rel="noreferrer" className="underline decoration-white/25 underline-offset-2 hover:text-white/75">
          ademark.dev
        </a>
        .
      </p>
    </details>
  );
}

function TabbedBenchmarkCard({ className, view }: { className?: string; view: PricingView }) {
  const [tab, setTab] = useState<BenchmarkTab>("per-hour");
  const [hours, setHours] = useState(300);

  const metric =
    tab === "per-hour"
      ? "One hour of the plan's computer. Lower is better."
      : tab === "monthly"
        ? `${formatCount(hours)} hours in a month, on each app's cheapest plan. Lower is better.`
        : "Included cloud hours that reset every month. Higher is better.";

  return (
    <figure className={cn(panel, "flex min-w-0 flex-col p-5 sm:p-6", className)}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          role="tablist"
          aria-label="Cloud cost comparisons"
          className="inline-flex rounded-full border border-white/10 bg-white/[0.03] p-0.5"
          onKeyDown={(event) => {
            const step = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
            if (!step) return;
            event.preventDefault();
            const index = BENCHMARK_TABS.findIndex((entry) => entry.id === tab);
            const next = BENCHMARK_TABS[(index + step + BENCHMARK_TABS.length) % BENCHMARK_TABS.length]!;
            setTab(next.id);
            (event.currentTarget.querySelector(`[data-tab="${next.id}"]`) as HTMLButtonElement | null)?.focus();
          }}
        >
          {BENCHMARK_TABS.map((entry) => {
            const active = tab === entry.id;
            return (
              <button
                key={entry.id}
                type="button"
                role="tab"
                id={`benchmark-tab-${entry.id}`}
                aria-controls="benchmark-panel"
                aria-selected={active}
                tabIndex={active ? 0 : -1}
                data-tab={entry.id}
                onClick={() => setTab(entry.id)}
                className={cn(
                  "focus-ring rounded-full px-3.5 py-1.5 text-[13px] font-medium transition-colors",
                  active ? "bg-white text-[#0b0a14]" : "text-white/60 hover:text-white",
                )}
              >
                {entry.label}
              </button>
            );
          })}
        </div>

        {tab === "monthly" ? (
          <div
            role="radiogroup"
            aria-label="Hours a month"
            className="inline-flex rounded-full border border-white/10 p-0.5"
            onKeyDown={(event) => {
              const step = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
              if (!step) return;
              event.preventDefault();
              const next = WORKLOADS[(WORKLOADS.indexOf(hours) + step + WORKLOADS.length) % WORKLOADS.length]!;
              setHours(next);
              (event.currentTarget.querySelector(`[data-hours="${next}"]`) as HTMLButtonElement | null)?.focus();
            }}
          >
            {WORKLOADS.map((value) => (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={hours === value}
                tabIndex={hours === value ? 0 : -1}
                data-hours={value}
                onClick={() => setHours(value)}
                className={cn(
                  "focus-ring rounded-full px-3 py-1 font-mono text-[12.5px] tabular-nums transition-colors",
                  hours === value ? "bg-white text-[#0b0a14]" : "text-white/60 hover:text-white",
                )}
              >
                {formatCount(value)} h
              </button>
            ))}
          </div>
        ) : null}
      </div>

      <div
        role="tabpanel"
        id="benchmark-panel"
        aria-labelledby={`benchmark-tab-${tab}`}
        tabIndex={0}
        className="focus-ring flex flex-1 flex-col rounded-[10px]"
      >
        <p className="mt-3 text-[13.5px] text-white/50">{metric}</p>

        <div className="mt-4 flex flex-1 flex-col justify-center gap-2">
          {tab === "per-hour" ? <PerHourBars view={view} /> : null}
          {tab === "monthly" ? <MonthlyBillBars view={view} hours={hours} /> : null}
          {tab === "free-hours" ? <FreeHoursBars view={view} /> : null}
        </div>
      </div>
    </figure>
  );
}

function Mark({ src, name, size = 26, className }: { src: string; name: string; size?: number; className?: string }) {
  return (
    <span className={cn("grid shrink-0 place-items-center overflow-hidden rounded-[7px] bg-white/[0.06]", className)} style={{ width: size, height: size }} title={name}>
      <img src={src} alt="" aria-hidden className="h-full w-full object-contain" />
    </span>
  );
}

type Bar = { id: string; name: string; sub: string; logo: string; source?: string; value: number; label: string; ade: boolean; /** The full price, struck before the label, on a DAEX bar that shows the ad price. */ struck?: string };

/** The struck full price before a bar's value. */
function Struck({ value }: { value?: string }) {
  if (!value) return null;
  return (
    <s className="mr-1.5 font-normal text-white/40 decoration-white/50">
      <span className="sr-only">Full price </span>
      {value}
    </s>
  );
}

/** Under Pricing v3, the Small offer in one sentence: free on paid plans, and on Free with ads where there are ads. */
export function smallOfferSentence(view: PricingView): string {
  if (view.freeSmallFree) return "Unlimited free Small computers on every plan.";
  return view.ads ? "Unlimited free Small computers on paid plans, and on Free with ads." : "Unlimited free Small computers on every paid plan.";
}

/** Best first: ascending for prices, descending for free hours; ADE wins a tie. */
function sortBars(bars: Bar[], higherIsBetter = false): Bar[] {
  return [...bars].sort((a, b) => (higherIsBetter ? b.value - a.value : a.value - b.value) || Number(b.ade) - Number(a.ade));
}

/** One vendor in a narrow card: name and value on one line, a thin bar under them, on the full track. */
function CompactBarRow({ bar, max }: { bar: Bar; max: number }) {
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-2">
        <Mark src={bar.logo} name={bar.name} size={22} />
        <span className="min-w-0 flex-1">
          <span className={cn("block truncate text-[13.5px]", bar.ade ? "font-semibold text-white" : "text-white/85")}>{bar.name}</span>
          {bar.sub ? <span className="block truncate text-[11.5px] text-white/45">{bar.sub}</span> : null}
        </span>
        <span className={cn("font-mono text-[13.5px] tabular-nums", bar.ade ? "font-semibold text-[#ffc861]" : "text-white/75")}>
          <Struck value={bar.struck} />
          {bar.label}
        </span>
      </div>
      <div className="h-2 overflow-hidden rounded-full bg-white/[0.05]">
        <div
          className={cn("h-full rounded-full transition-[width] duration-500 ease-out", bar.ade ? "bg-[#ffc861]" : "bg-white/[0.24]")}
          style={{ width: `${bar.value > 0 ? Math.min(100, Math.max(1.5, (bar.value / max) * 100)) : 1}%` }}
        />
      </div>
    </div>
  );
}

/**
 * One vendor on one line. The bar stops at 80% of the track so the value always fits after it.
 * A phone has no room for the name column beside the bar, so it gets the compact row.
 */
function BarRow({ bar, max }: { bar: Bar; max: number }) {
  const width = !Number.isFinite(bar.value)
    ? 80
    : bar.value > 0
      ? Math.min(80, Math.max(1.5, (bar.value / max) * 80))
      : 1;
  return (
    <>
      <div className="sm:hidden">
        <CompactBarRow bar={bar} max={max} />
      </div>
      <div className="hidden grid-cols-[26px_minmax(0,224px)_1fr] items-center gap-2.5 sm:grid">
        <Mark src={bar.logo} name={bar.name} size={26} />
        <div className="min-w-0">
          {bar.source ? (
            <a href={bar.source} target="_blank" rel="noreferrer" className="block truncate text-[13.5px] font-medium leading-tight text-white/90 hover:text-white">
              {bar.name}
            </a>
          ) : (
            <span className="block truncate text-[13.5px] font-semibold leading-tight text-white">{bar.name}</span>
          )}
          <span className="block truncate text-[12px] leading-tight text-white/45">{bar.sub}</span>
        </div>
        <div className="relative flex h-8 items-center rounded-[7px] bg-white/[0.035]">
          <div
            className={cn("absolute inset-y-1 left-1 rounded-[5px] transition-[width] duration-500 ease-out", bar.ade ? "bg-[#ffc861]" : "bg-white/[0.2]")}
            style={{ width: `calc(${width}% - 4px)` }}
          />
          <span
            className={cn("absolute whitespace-nowrap pl-2.5 font-mono text-[13.5px] tabular-nums transition-[left] duration-500 ease-out", bar.ade ? "font-semibold text-[#ffc861]" : "text-white/80")}
            style={{ left: `${width}%` }}
          >
            <Struck value={bar.struck} />
            {bar.label}
          </span>
        </div>
      </div>
    </>
  );
}

const WORKLOADS = [100, 300, 1000];

/** An ADE row's bill: its value and label, and the plan it runs on. */
function adeBillBar(id: string, size: { label: string; machine: string }, cost: ReturnType<typeof adeMediumMonthly>, full?: ReturnType<typeof adeMediumMonthly>, tag = ""): Bar[] {
  if (!cost) return [];
  const struck = full && full.costUsd !== cost.costUsd ? formatUsd(full.costUsd) : undefined;
  return [{ id, name: `${BRAND.CLOUD_NAME} ${size.label}`, sub: `${size.machine} · ${cost.plan.name} plan${struck ? tag : ""}`, logo: ADE_LOGO, value: cost.costUsd, label: formatUsd(cost.costUsd), ade: true, struck }];
}

function MonthlyBillBars({ view, hours }: { view: PricingView; hours: number }) {
  const rates = adeRates(view);
  const tag = withAdsTag(view);
  const bars = sortBars([
    ...adeBillBar("ade-small", ADE_SMALL, adeSmallMonthly(hours, rates.freeSmall), view.withAds ? adeSmallMonthly(hours, rates.freeSmallFull) : undefined, tag),
    ...adeBillBar("ade-medium", ADE_MEDIUM, adeMediumMonthly(hours, rates.medium), view.withAds ? adeMediumMonthly(hours, rates.mediumFull) : undefined, tag),
    ...RIVALS.flatMap((rival): Bar[] => {
      const value = rival.monthlyUsd?.(hours);
      if (value == null) return [];
      return [
        {
          id: rival.id,
          name: rival.name,
          sub: [rival.machine, rival.planFor?.(hours) ?? rival.plan].filter(Boolean).join(" · "),
          logo: rival.logo,
          source: rival.source,
          value,
          label: `${rival.estimate ? "≈" : ""}${formatUsd(value)}`,
          ade: false,
        },
      ];
    }),
  ]);
  const max = Math.max(...bars.map((bar) => bar.value), 1);
  return (
    <>
      {bars.map((bar) => (
        <BarRow key={bar.id} bar={bar} max={max} />
      ))}
    </>
  );
}

function FreeHoursBars({ view }: { view: PricingView }) {
  const rates = adeRates(view);
  const tag = withAdsTag(view);
  const hoursAt = (rate: number) => Math.floor(FREE_PLAN.hours / rate + 1e-9);
  const smallFree = rates.freeSmall > 0 ? hoursAt(rates.freeSmall) : Number.POSITIVE_INFINITY;
  const mediumFree = view.v3 ? hoursAt(rates.medium) : FREE_PLAN.hours;
  const bars = sortBars(
    [
      {
        id: "ade-small",
        name: `${BRAND.CLOUD_NAME} ${ADE_SMALL.label}`,
        sub: `No card${view.withAds ? tag : ""}`,
        logo: ADE_LOGO,
        value: smallFree,
        label: Number.isFinite(smallFree) ? `${formatCount(smallFree)} h` : "Unlimited",
        ade: true,
        struck: view.withAds && rates.freeSmallFull > 0 ? `${formatCount(hoursAt(rates.freeSmallFull))} h` : undefined,
      },
      {
        id: "ade-medium",
        name: `${BRAND.CLOUD_NAME} ${ADE_MEDIUM.label}`,
        sub: `No card${view.withAds ? tag : ""}`,
        logo: ADE_LOGO,
        value: mediumFree,
        label: `${formatCount(mediumFree)} h`,
        ade: true,
        struck: view.withAds ? `${formatCount(hoursAt(rates.mediumFull))} h` : undefined,
      },
      ...RIVALS.filter((rival) => rival.freeHours).map((rival): Bar => ({
        id: rival.id,
        name: rival.name,
        sub: "Its own estimate",
        logo: rival.logo,
        source: rival.source,
        value: rival.freeHours,
        label: `${rival.estimate ? "≈" : ""}${rival.freeHours} h`,
        ade: false,
      })),
    ],
    true,
  );
  const none = RIVALS.filter((rival) => rival.freeHours === 0);
  const max = (Math.max(...bars.map((entry) => entry.value).filter(Number.isFinite)) * 4) / 3;
  return (
    <>
      {bars.map((bar) => (
        <BarRow key={bar.id} bar={bar} max={max} />
      ))}
      {none.length > 0 ? (
        <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-white/[0.06] pt-3">
          <span className="font-mono text-[12.5px] text-white/45">0 h / mo:</span>
          {none.map((rival) => (
            <span key={rival.id} className="inline-flex items-center gap-1.5 text-[13px] text-white/65">
              <Mark src={rival.logo} name={rival.name} size={20} />
              {rival.name}
            </span>
          ))}
        </div>
      ) : null}
    </>
  );
}

function PerHourBars({ view }: { view: PricingView }) {
  const cents = (value: number) => (value === 0 ? "0¢" : `${value < 10 ? value.toFixed(1) : Math.round(value)}¢`);
  const rates = adeRates(view);
  const smallPlans = !view.v3 || view.withAds || view.freeSmallFree ? "Every plan" : "Paid plans";
  const bars = sortBars([
    { id: "ade-small", name: `${BRAND.NAME} ${ADE_SMALL.label}`, sub: `${smallPlans}${withAdsTag(view)} · ${ADE_SMALL.machine}`, logo: ADE_LOGO, value: 0, label: cents(0), ade: true },
    ...PRICING_PLANS.filter((plan) => plan.priceUsd > 0).map((plan): Bar => {
      const value = (plan.priceUsd * 100 * rates.medium) / plan.hours;
      const full = (plan.priceUsd * 100 * rates.mediumFull) / plan.hours;
      const struck = view.withAds && cents(full) !== cents(value) ? cents(full) : undefined;
      return { id: `ade-${plan.id}`, name: `${BRAND.NAME} ${plan.name} · ${ADE_MEDIUM.label}`, sub: `$${plan.priceUsd} plan avg${struck ? withAdsTag(view) : ""} · ${ADE_MEDIUM.machine}`, logo: ADE_LOGO, value, label: cents(value), ade: true, struck };
    }),
    ...RIVALS.map((rival): Bar => ({
      id: rival.id,
      name: rival.name,
      sub: [`${rival.rateKind[0]!.toUpperCase()}${rival.rateKind.slice(1)}`, rival.machine].filter(Boolean).join(" · "),
      logo: rival.logo,
      source: rival.source,
      value: rival.perHourCents,
      label: `${rival.estimate ? "≈" : ""}${cents(rival.perHourCents)}`,
      ade: false,
    })),
  ]);
  const max = Math.max(...bars.map((bar) => bar.value));
  return (
    <>
      {bars.map((bar) => (
        <BarRow key={bar.id} bar={bar} max={max} />
      ))}
    </>
  );
}

/** Right column beside the benchmarks: what runs on DAEX Cloud + apps with no cloud at all. */
function NoCloudAndLineupCard({ className, view }: { className?: string; view: PricingView }) {
  const phone = view.machines.find((machine) => machine.kind === "iphone");
  const freePhoneMin = phone ? view.timeOn(FREE_PLAN.hours, phone) : 50;
  const mac = view.machines.find((machine) => machine.kind === "mac");
  const freeMacMin = mac ? view.timeOn(FREE_PLAN.hours, mac) : null;

  const lineup: Array<{ icon: ReactNode; name: string; detail: string; accent: string }> = [
    {
      icon: <LinuxMark className="h-4 w-4" />,
      name: "Linux VMs",
      detail: view.freeSmallFree || !view.v3 || view.withAds ? "Small free unlimited · Docker & Android" : "Free on paid plans · Docker & Android",
      accent: "text-[color:var(--color-lamp)]",
    },
    {
      icon: <AppleMark className="h-4 w-4" />,
      name: "Mac VMs",
      detail: freeMacMin != null ? `6 CPUs, Xcode · ${formatCount(freeMacMin)} min on Free` : "6 CPUs, Xcode builds on demand",
      accent: "text-[#c4b5fd]",
    },
    {
      icon: <Smartphone className="h-4 w-4" />,
      name: "iOS Cloud Simulators",
      detail: `${formatCount(freePhoneMin)} min on Free · auto-stops after 5 idle min`,
      accent: "text-[#fdba74]",
    },
  ];

  return (
    <div className={cn(panel, "flex flex-col justify-between p-5 sm:p-6", className)}>
      <div>
        <h3 className="text-[15px] font-semibold text-white">Included in {BRAND.CLOUD_NAME}</h3>
        <ul className="mt-3.5 flex flex-col gap-2.5">
          {lineup.map((item) => (
            <li key={item.name} className="flex items-start gap-3 rounded-[12px] border border-white/[0.06] bg-white/[0.025] px-3 py-2.5">
              <span className={cn("mt-0.5 shrink-0", item.accent)}>{item.icon}</span>
              <span className="min-w-0">
                <span className="block text-[13.5px] font-medium leading-tight text-white">{item.name}</span>
                <span className="mt-0.5 block text-[12px] leading-snug text-white/50">{item.detail}</span>
              </span>
            </li>
          ))}
        </ul>
      </div>

      <div className="mt-5 border-t border-white/[0.07] pt-4">
        <div className="flex items-baseline justify-between gap-2">
          <h3 className="text-[14px] font-semibold text-white/85">No cloud at all</h3>
          <span className="text-[12px] text-white/40">Local only</span>
        </div>
        <ul className="mt-3 grid grid-cols-2 gap-x-3 gap-y-2.5">
          {NO_CLOUD.map((app) => (
            <li key={app.name} className="flex min-w-0 items-center gap-2 opacity-55 grayscale">
              <Mark src={app.logo} name={app.name} size={22} />
              <span className="min-w-0 truncate text-[12.5px] text-white/75">
                {app.name.split(".").map((part, i) => (
                  <Fragment key={i}>
                    {i > 0 ? (
                      <>
                        .<wbr />
                      </>
                    ) : null}
                    {part}
                  </Fragment>
                ))}
              </span>
            </li>
          ))}
        </ul>

        <Link
          to="/pricing"
          data-ade-analytics-feature={MARKETING_FEATURES.VIEW_PRICING}
          className="focus-ring mt-4 inline-flex items-center gap-1.5 text-[13.5px] font-medium text-[color:var(--color-lamp)] transition-colors hover:text-[#ffe1a6]"
        >
          Compare plans & credits <ArrowRight className="h-3.5 w-3.5" />
        </Link>
      </div>
    </div>
  );
}
