import { Smartphone } from "lucide-react";
import { AppleMark } from "../home/marks";
import { HOURLY_SIZES, PHONE_CREDITS_PER_MINUTE, SMALL_SIZE, UNIT, formatCount, hoursOnSize, type PricingPlan } from "../../lib/cloudPricing";
import { cn } from "../../lib/cn";
import type { Machine, PricingView } from "../../lib/pricingView";

/** One-line compact spec so card rows never wrap onto 4-5 lines (full specs live in `#rates` below). */
function compactSpec(machine: Machine): string {
  if (machine.kind === "mac") return "6 CPUs · 8 GB · Xcode";
  if (machine.kind === "iphone") return "On-demand · no Mac";
  if (machine.id === "medium") return "4 CPUs · 8 GB";
  if (machine.id === "large") return "4 CPUs · 8 GB · Docker";
  if (machine.id === "xlarge") return "4 CPUs · 16 GB · Docker";
  return machine.specs;
}

/**
 * What a plan gets: the Small Linux box as one tight highlight row, then the
 * month's credits and compact single-line allowances for every bigger machine
 * so all four cards read cleanly across without towering down the page.
 */
export function PlanAllowance({ plan, free, view }: { plan: PricingPlan; free: boolean; view: PricingView }) {
  if (!view.v3) {
    return (
      <div className="mt-4 border-t border-white/[0.08] pt-4">
        <div className="flex items-center justify-between gap-2 rounded-[12px] border border-white/[0.07] bg-white/[0.03] px-3 py-2">
          <div className="min-w-0">
            <span className="block truncate text-[13.5px] font-medium text-white">Small Linux</span>
            <span className="block truncate text-[11.5px] text-white/45">
              {SMALL_SIZE.cpu} CPUs · {SMALL_SIZE.memoryGb} GB
            </span>
          </div>
          <div className="shrink-0 text-right">
            <span className="block font-display text-[17px] leading-none text-[color:var(--color-lamp)]">Unlimited</span>
            <span className="mt-0.5 block text-[11px] text-white/45">{free ? "with ads on" : "free"}</span>
          </div>
        </div>

        <p className="mt-4 flex items-baseline gap-1.5 whitespace-nowrap">
          <span className="font-display text-[28px] leading-none text-white tabular-nums">{formatCount(plan.hours)}</span>
          <span className="text-[13.5px] text-white/65">{UNIT.many} / mo</span>
        </p>
        <div className="mt-1 flex items-baseline justify-between gap-2 text-[12px] text-white/45">
          <span>Shared pool — spend on any:</span>
          <a href="#rates" className="shrink-0 text-white/40 underline decoration-white/20 underline-offset-2 transition-colors hover:text-white/75">
            Rates ↓
          </a>
        </div>
        <ul className="mt-1.5 divide-y divide-white/[0.05]">
          {HOURLY_SIZES.map((size) => (
            <AllowanceRow
              key={size.id}
              name={size.label}
              detail={`${size.cpu} CPUs · ${size.memoryGb} GB${size.full ? " · Docker" : ""}`}
              value={formatCount(hoursOnSize(plan.hours, size) ?? 0)}
              unit="h"
            />
          ))}
          <AllowanceRow
            name="iOS Simulator"
            detail="On-demand · no Mac"
            value={formatCount(Math.floor(plan.hours / PHONE_CREDITS_PER_MINUTE))}
            unit="min"
            phone
          />
        </ul>
      </div>
    );
  }

  const smallIsUnlimited = !free || view.freeSmallFree || view.withAds;
  const smallRightTop = smallIsUnlimited ? "Unlimited" : `${formatCount(view.freeSmall.now)} ${UNIT.many}`;
  const smallRightSub =
    !free || view.freeSmallFree
      ? "free"
      : view.withAds
        ? "free with ads"
        : "per hour";

  const macMachine = view.machines.find((machine) => machine.kind === "mac");
  const iphoneMachine = view.machines.find((machine) => machine.kind === "iphone");
  const mergeApple =
    macMachine != null &&
    iphoneMachine != null &&
    macMachine.per === iphoneMachine.per &&
    macMachine.price.now === iphoneMachine.price.now;
  const visibleMachines = mergeApple
    ? view.machines.filter((machine) => machine.kind !== "iphone")
    : view.machines;

  return (
    <div className="mt-4 border-t border-white/[0.08] pt-4">
      <div className="flex items-center justify-between gap-2 rounded-[12px] border border-white/[0.07] bg-white/[0.03] px-3 py-2">
        <div className="min-w-0">
          <span className="block truncate text-[13.5px] font-medium text-white">Small Linux</span>
          <span className="block truncate text-[11.5px] text-white/45">
            {SMALL_SIZE.cpu} CPU · {SMALL_SIZE.memoryGb} GB
          </span>
        </div>
        <div className="shrink-0 text-right">
          <span
            className={cn(
              "block font-display text-[17px] leading-none tabular-nums",
              smallIsUnlimited ? "text-[color:var(--color-lamp)]" : "text-white",
            )}
          >
            {smallRightTop}
          </span>
          <span className="mt-0.5 block text-[11px] text-white/45">{smallRightSub}</span>
        </div>
      </div>

      <p className="mt-4 flex items-baseline gap-1.5 whitespace-nowrap">
        <span className="font-display text-[28px] leading-none text-white tabular-nums">{formatCount(view.credits(plan.hours))}</span>
        <span className="text-[13.5px] text-white/65">{UNIT.many} / mo</span>
      </p>
      <div className="mt-1 flex items-baseline justify-between gap-2 text-[12px] text-white/45">
        <span>Shared pool — spend on any:</span>
        <a href="#rates" className="shrink-0 text-white/40 underline decoration-white/20 underline-offset-2 transition-colors hover:text-white/75">
          Rates ↓
        </a>
      </div>

      <ul className="mt-1.5 divide-y divide-white/[0.05]">
        {visibleMachines.map((machine) => {
          const isMergedApple = mergeApple && machine.kind === "mac";
          const time = view.timeOn(plan.hours, machine);
          const without = view.timeOnFull(plan.hours, machine);
          const inHours = machine.per === "hour" || (without ?? time) >= 120;
          const shown = (minutesOrHours: number) => formatCount(machine.per === "minute" && inHours ? Math.floor(minutesOrHours / 60) : minutesOrHours);
          return (
            <AllowanceRow
              key={isMergedApple ? "mac-or-iphone" : machine.id}
              name={
                isMergedApple
                  ? "Mac VM or iOS Sim"
                  : machine.kind === "linux"
                    ? (HOURLY_SIZES.find((size) => size.id === machine.id)?.label ?? machine.name)
                    : machine.name
              }
              detail={isMergedApple ? "On-demand · Xcode & iOS" : compactSpec(machine)}
              value={shown(time)}
              unit={inHours ? "h" : "min"}
              phone={isMergedApple || machine.kind === "iphone"}
              mac={isMergedApple || machine.kind === "mac"}
            />
          );
        })}
      </ul>
    </div>
  );
}

/** The Free card's small print about Small under Pricing v3. */
export function freeSmallNote(view: PricingView): string {
  if (view.freeSmallFree) return "Small computers are free on every plan.";
  const rate = `${formatCount(view.freeSmall.struck ?? view.freeSmall.now)} ${UNIT.many}/hr`;
  if (!view.ads) return `Small: ${rate} on Free, free on paid plans.`;
  return `Small: free with ads · ${rate} without.`;
}

/** One compact machine row in a plan's allowance: single-line spec on left, aligned value on right. */
function AllowanceRow({
  name,
  detail,
  value,
  unit,
  phone,
  mac,
  note,
}: {
  name: string;
  detail: string;
  value: string;
  unit: string;
  phone?: boolean;
  mac?: boolean;
  note?: string;
}) {
  return (
    <li className="grid list-none grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 py-1.5">
      <span className="min-w-0">
        <span className="flex items-center gap-1.5 whitespace-nowrap text-[13.5px] font-medium leading-tight text-white/90">
          {mac ? <AppleMark className="h-3.5 w-3.5 shrink-0 text-white/80" /> : null}
          {phone ? <Smartphone className="h-3.5 w-3.5 shrink-0 text-[#fdba74]" /> : null}
          {name}
        </span>
        <span className="mt-0.5 block truncate text-[11.5px] leading-tight text-white/40">{detail}</span>
      </span>
      <span className="shrink-0 text-right leading-none">
        <span className="font-display text-[19px] leading-none text-white tabular-nums">{value}</span>
        <span className="pl-1 text-[11.5px] text-white/45">{unit}</span>
        {note ? <span className="mt-0.5 block whitespace-nowrap text-[11px] leading-tight text-white/38 tabular-nums">{note}</span> : null}
      </span>
    </li>
  );
}
