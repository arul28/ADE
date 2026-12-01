import { useMemo, useRef } from "react";
import {
  cloudAdsViewOf,
  cloudFullPriceReasonLine,
  cloudPriceNowCompact,
  cloudPriceNowText,
  cloudPricingOf,
} from "../../../shared/cloudAdPriceWords";
import { cloudUnitWords } from "../../../shared/cloudUnitWords";
import { cloudMacPricePerMinute } from "../../../shared/cloudMac";
import { useAdeCloudLaneComputers } from "../../state/adeCloudLaneIndex";
import { useCloudAccount } from "../../state/cloudAccountStore";
import type { CloudLaneRowNote } from "./cloudLanesWithoutComputer";

const NONE: ReadonlyMap<string, CloudLaneRowNote> = new Map();

/**
 * Pricing v3's quiet word on a cloud lane's header in the Work list: what its
 * computer costs now ("8/h with ads", "10/h · Full price", a Mac "4/min with ads"), with the full
 * line and the reason as its tooltip. Awake computers only; nothing without
 * Pricing v3.
 *
 * One map for the whole list, from two stores the list already follows (the
 * account and the lane index): no read, timer or subscription of its own. The
 * map keeps its identity while no note changes, so lane headers don't
 * re-render on an account read that moved nothing.
 */
export function useCloudLanePriceNotes(): ReadonlyMap<string, CloudLaneRowNote> {
  const account = useCloudAccount();
  const { computers } = useAdeCloudLaneComputers();
  const last = useRef<ReadonlyMap<string, CloudLaneRowNote>>(NONE);
  return useMemo(() => {
    const pricing = cloudPricingOf(account);
    if (!pricing) return (last.current = NONE);
    const view = cloudAdsViewOf(account);
    const words = cloudUnitWords(account);
    const byInstance = new Map(pricing.computers.map((entry) => [entry.instanceId, entry]));
    const next = new Map<string, CloudLaneRowNote>();
    for (const computer of computers) {
      if (computer.state !== "running") continue;
      const listed = byInstance.get(computer.instanceId);
      if (!listed) continue;
      // A Mac's price comes an hour from the server and reads a minute ("4/min with ads"), as on every Mac surface.
      const mac = computer.os === "mac";
      const price = mac ? cloudMacPricePerMinute(listed) : listed;
      const unit = mac ? "minute" : "hour";
      const reason = cloudFullPriceReasonLine(price, view);
      const compact = cloudPriceNowCompact(price, view, words, unit);
      next.set(computer.laneId, {
        // The short form of the reason: why the full price while ads are on, or why the ad price while they are off.
        label: !reason ? compact : `${compact} · ${price.now === "full" ? "Full price" : "until ad time ends"}`,
        title: [cloudPriceNowText(price, view, words, unit), reason].filter(Boolean).join(". "),
      });
    }
    const previous = last.current;
    const same = previous.size === next.size
      && [...next].every(([laneId, note]) => previous.get(laneId)?.label === note.label && previous.get(laneId)?.title === note.title);
    if (!same) last.current = next.size ? next : NONE;
    return last.current;
  }, [account, computers]);
}
