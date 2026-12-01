import { useEffect, useState, useSyncExternalStore } from "react";

/**
 * At most one sponsored card on screen (Gravity's rule, and ours): the first
 * card on screen, an ad under a reply or an agent's Sponsored pick, holds the
 * place; every other one shows none, or folds, until it lets go. The prompt
 * box reads it too, so no ADE upgrade button stands beside a sponsored card.
 *
 * A routed card (a card for a lane the chat made, `SponsoredRoutedSlot`)
 * holds it yielding: any other card that wants the place takes it from it, so
 * a chat's own card comes first and still one card shows. So a routed card is
 * never starved, it may take the place from a chat's own reply or timed card
 * (one held with its `card` named) once that card was on screen
 * `replacesAfterMs`; that card then does not take it back while the routed
 * card holds it, and shows again once it lets go.
 */

let holder: string | null = null;
let holderYields = false;
/** The card the holder named (a reply's or a timed card's key): only such a holding may be replaced, after a while. */
let holderCard: string | null = null;
let heldSince = 0;
/** Cards a routed card replaced, by `${slotId}\n${card}`: they wait while another holds the place. */
const replaced = new Set<string>();
const REPLACED_LIMIT = 50;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

type HoldOptions = {
  /** Any card that doesn't yield may take it over (a routed card). */
  yields?: boolean;
  /** The card shown (a chat's own reply or timed card): a yielding card may replace it after a while. */
  card?: string | null;
  /** A yielding card: takes the place from a named card held at least this long. */
  replacesAfterMs?: number | null;
};

/** Whether `slotId` may take the place now (`holdSponsoredPlace` with the same options would). */
export function sponsoredPlaceFreeNow(slotId: string, { yields = false, card = null, replacesAfterMs = null }: HoldOptions = {}, now = Date.now()): boolean {
  if (holder === null || holder === slotId) return true;
  if (card && replaced.has(`${slotId}\n${card}`)) return false;
  if (holderYields && !yields) return true;
  return yields && replacesAfterMs != null && !holderYields && holderCard != null && now - heldSince >= replacesAfterMs;
}

/** When a yielding card waiting `replacesAfterMs` may replace the card holding the place: ms from now, or null (it never may). */
export function sponsoredPlaceReplaceableIn(replacesAfterMs: number, now = Date.now()): number | null {
  if (holder === null || holderYields || holderCard == null) return null;
  return Math.max(0, heldSince + replacesAfterMs - now);
}

/** Takes the one place for `slotId`; true when it holds it. */
export function holdSponsoredPlace(slotId: string, options: HoldOptions = {}, now = Date.now()): boolean {
  const card = options.card ?? null;
  if (holder === slotId) {
    // The same slot shows another card: its time on screen starts again.
    if (card !== holderCard) {
      holderCard = card;
      heldSince = now;
    }
    return true;
  }
  if (!sponsoredPlaceFreeNow(slotId, options, now)) return false;
  if (holder !== null && !holderYields && holderCard != null) {
    replaced.add(`${holder}\n${holderCard}`);
    if (replaced.size > REPLACED_LIMIT) replaced.delete(replaced.values().next().value as string);
  }
  holder = slotId;
  holderYields = options.yields === true;
  holderCard = card;
  heldSince = now;
  emit();
  return true;
}

export function releaseSponsoredPlace(slotId: string): void {
  if (holder !== slotId) return;
  holder = null;
  holderYields = false;
  holderCard = null;
  emit();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Who holds the place now (null: no sponsored card on screen). */
export function useSponsoredPlaceHolder(): string | null {
  return useSyncExternalStore(subscribe, () => holder, () => null);
}

/** Whether `slotId` may take the place now: free, its own, or held by a yielding card while this one doesn't yield. */
export function useSponsoredPlaceFree(slotId: string, yields = false): boolean {
  return useSyncExternalStore(subscribe, () => holder === null || holder === slotId || (holderYields && !yields), () => true);
}

/** Whether a sponsored card is on screen anywhere in this window. */
export function useSponsoredCardOnScreen(): boolean {
  return useSponsoredPlaceHolder() !== null;
}

/** Whether `ref`'s element has at least `threshold` of itself on screen. */
export function useOnScreen(ref: React.RefObject<HTMLElement | null>, threshold: number, active: boolean): boolean {
  const [onScreen, setOnScreen] = useState(false);
  useEffect(() => {
    const element = ref.current;
    if (!active || !element || typeof IntersectionObserver === "undefined") {
      setOnScreen(false);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[entries.length - 1];
        if (entry) setOnScreen(entry.isIntersecting && entry.intersectionRatio >= threshold);
      },
      { threshold: [0, threshold] },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref, threshold, active]);
  return onScreen;
}
