/**
 * An account's banked limit resets: the account's last row ("Resets · 3
 * available"), which opens a panel that says what each kind does, when it
 * lapses, why it cannot be used now, and asks before it spends one.
 *
 * Spending one is final and resets are scarce, so the button never spends on
 * the first click: it opens a confirm step that shows the limit before and
 * after ("Weekly 0% left → about 31% left"), the way the provider's own page asks.
 */
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { ArrowClockwise, CaretDown } from "@phosphor-icons/react";
import type {
  UsageAccount,
  UsageResetCreditGroup,
  UsageResetCreditKind,
} from "../../../shared/types";
import type { OpenProjectBinding } from "../../../shared/types/core";
import {
  RESET_BLOCK_TEXT,
  RESET_CREDIT_OUTCOME_TEXT,
  boundResetCreditGroups,
  resetCreditOutcomeText,
  resetCreditPreview,
  resetGroupCounts,
  resetKindEffect,
  resetKindName,
  resetKindSpoken,
} from "../../../shared/usageResetCredit";
import { BRAND } from "../../../shared/brand";
import { captureError } from "../../../shared/sentry/capture";
import { isAdeAvailable } from "../../lib/adeAvailability";
import type { AccountWindowCell } from "./usageLimitModel";

/** How long a result line stays before the row goes quiet again. */
const RESET_OUTCOME_MS = 6_000;

/** One kind of reset as the panel shows it. `kind` is null for an older host that sent only a count. */
type ResetGroupView = Omit<UsageResetCreditGroup, "kind"> & { kind: UsageResetCreditKind | null };

/**
 * The groups to show, or an empty list. The snapshot can come from another
 * machine, so its groups are checked like a peer's. An older host sends only
 * the count; that becomes one group of unknown kind, spendable, so its credit
 * is not lost.
 */
export function resetGroupsOf(credits: UsageAccount["resetCredits"] | undefined): ResetGroupView[] {
  if (!credits) return [];
  const groups = boundResetCreditGroups(credits.groups, credits.availableCount);
  if (groups.length > 0) return groups;
  if (credits.availableCount <= 0) return [];
  return [{
    kind: null,
    count: credits.availableCount,
    ...(credits.nextExpiresAt ? { expiresAt: credits.nextExpiresAt } : {}),
    next: true,
  }];
}

/**
 * Spending one of an account's resets, and the line that says how it went.
 *
 * It lives in the account's row, not in the panel: spending the last reset
 * empties the account's resets, which closes the panel before the host
 * answers, and the answer must still be shown.
 */
export function useResetSpend(accountId: string | null, pin: OpenProjectBinding | null) {
  const [spending, setSpending] = useState(false);
  const [outcome, setOutcome] = useState<string | null>(null);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  useEffect(() => {
    if (!outcome) return;
    const timer = window.setTimeout(() => {
      if (mountedRef.current) setOutcome(null);
    }, RESET_OUTCOME_MS);
    return () => window.clearTimeout(timer);
  }, [outcome]);

  const spend = useCallback(async (kind: UsageResetCreditKind | null) => {
    if (!accountId) return;
    setSpending(true);
    setOutcome(null);
    try {
      const consume = window.ade?.usage?.consumeResetCredit;
      // The kind lets the host refuse a spend whose next reset changed since
      // the person confirmed this one.
      const result = isAdeAvailable(consume) ? await consume({ accountId, ...(kind ? { kind } : {}) }, pin) : null;
      if (mountedRef.current) setOutcome(resetCreditOutcomeText(result, kind ?? undefined));
    } catch (error) {
      // The host logs its own failures; this catches a bridge or IPC throw.
      captureError(error, {
        tags: { action: "usage.consumeResetCredit" },
        fingerprint: ["usage.reset_spend.bridge_failed"],
        level: "warning",
        handled: true,
      });
      if (mountedRef.current) setOutcome(RESET_CREDIT_OUTCOME_TEXT.failure);
    } finally {
      if (mountedRef.current) setSpending(false);
    }
  }, [accountId, pin]);
  const clearOutcome = useCallback(() => setOutcome(null), []);

  return { spending, outcome, spend, clearOutcome };
}

export type ResetSpend = ReturnType<typeof useResetSpend>;

function formatExpiry(iso: string | undefined, nowMs: number): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return null;
  const sameYear = date.getFullYear() === new Date(nowMs).getFullYear();
  return `Expires ${date.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    ...(sameYear ? {} : { year: "numeric" }),
  })}`;
}

/** The used percent of the 5-hour and weekly limits, from the account's bars. */
function usedNow(cells: readonly AccountWindowCell[]): { fiveHour?: number; weekly?: number } {
  const used: { fiveHour?: number; weekly?: number } = {};
  for (const { segment } of cells) {
    const percent = 100 - segment.percentLeft;
    if (segment.window.windowType === "five_hour") used.fiveHour = percent;
    else if (segment.window.windowType === "weekly") used.weekly = percent;
  }
  return used;
}

/**
 * The account's last row: "Resets · 3 available · 1 waiting", in the same
 * shape as the limit rows above it. It opens and closes the panel.
 */
export function ResetCreditsRow({
  groups,
  open,
  onToggle,
  controls,
  ready,
}: {
  groups: ResetGroupView[];
  open: boolean;
  onToggle: () => void;
  /** The panel's id, for `aria-controls`. */
  controls: string;
  /** A reset can be spent now and the account is at a limit: the row says so. */
  ready: boolean;
}) {
  const { available, waiting } = resetGroupCounts(groups);
  return (
    <button
      type="button"
      className="usage-limit-row usage-reset-row"
      data-ready={ready ? "true" : undefined}
      aria-expanded={open}
      aria-controls={controls}
      onClick={onToggle}
    >
      <span className="usage-limit-label">
        <ArrowClockwise size={11} aria-hidden />
        Resets
      </span>
      <span className="usage-limit-value">
        {available > 0 ? (
          <>
            <b>{available}</b> available
          </>
        ) : null}
        {available > 0 && waiting > 0 ? <span className="usage-limit-sep">·</span> : null}
        {waiting > 0 ? (
          available > 0 ? <>{waiting} waiting</> : <><b>{waiting}</b> waiting</>
        ) : null}
        <CaretDown size={10} aria-hidden className="usage-reset-caret" />
      </span>
    </button>
  );
}

/** The result of the last spend, under the account's rows. */
export function ResetOutcomeLine({ outcome }: { outcome: string | null }) {
  return outcome ? <p role="status" className="usage-reset-outcome">{outcome}</p> : null;
}

/** The panel under the bars: one block per kind, with the way to spend one. */
export function ResetCreditsPanel({
  id,
  groups,
  cells,
  resetSpend,
  nowMs,
  creditsOnName,
}: {
  id: string;
  groups: ResetGroupView[];
  cells: readonly AccountWindowCell[];
  /** The account row's spend: it outlives this panel. */
  resetSpend: ResetSpend;
  nowMs: number;
  /** The other machine the resets are banked on, when they are not this one's. */
  creditsOnName: string | null;
}) {
  const [confirming, setConfirming] = useState<UsageResetCreditKind | "unknown" | null>(null);
  const { spending, spend, clearOutcome } = resetSpend;

  // Read the bridge at render: the web client and older preloads do not have it.
  const canSpendHere = isAdeAvailable(window.ade?.usage?.consumeResetCredit);
  const used = usedNow(cells);
  const nextGroup = groups.find((group) => group.next);
  // Why each kind cannot be spent now, or null when it can. The provider
  // spends resets in its own order, so a usable kind that is not next waits.
  const reasons = new Map(groups.map((group) => [
    group.kind ?? "unknown",
    group.blocked
      ? RESET_BLOCK_TEXT[group.blocked]
      : !group.next && nextGroup
        ? `${resetKindName(nextGroup.kind)} is used first.`
        : !canSpendHere
          ? `Use it in ${BRAND.NAME} on a computer.`
          : null,
  ] as const));
  // The spend claims whatever the provider uses next. An open confirm step
  // whose kind is gone, blocked or no longer next would name the wrong reset,
  // so it closes when a new reading changes that.
  const confirmable = confirming !== null && reasons.get(confirming) === null;
  useEffect(() => {
    if (confirming !== null && !confirmable && !spending) setConfirming(null);
  }, [confirming, confirmable, spending]);

  const confirmSpend = useCallback(async (kind: UsageResetCreditKind | null) => {
    await spend(kind);
    setConfirming(null);
  }, [spend]);

  return (
    <div id={id} className="usage-resets" role="region" aria-label="Limit resets">
      {groups.map((group) => {
        const key = group.kind ?? "unknown";
        const expiry = formatExpiry(group.expiresAt, nowMs);
        const reason = reasons.get(key) ?? null;
        const waiting = group.blocked ? 0 : group.waiting ?? 0;
        return (
          <div key={key} className="usage-reset" data-blocked={reason ? "true" : undefined}>
            <div className="usage-reset-title">
              <span className="usage-reset-name">{resetKindName(group.kind)}</span>
              <span className="usage-reset-count" aria-label={`${group.count} left`}>× {group.count}</span>
            </div>
            {expiry ? <span className="usage-reset-expiry">{expiry}</span> : null}
            <p className="usage-reset-effect">
              {resetKindEffect(group.kind, group.givesBackPercent)}
              {waiting > 0 ? ` ${waiting} of these can't be used yet.` : ""}
            </p>

            {confirming === key && !reason ? (
              <ResetConfirm
                kind={group.kind}
                preview={resetCreditPreview(group, used)}
                spending={spending}
                onCancel={() => setConfirming(null)}
                onConfirm={() => void confirmSpend(group.kind)}
              />
            ) : (
              <div className="usage-reset-actions">
                <span className="usage-reset-reason">
                  {reason ?? (creditsOnName ? `Banked on ${creditsOnName}. ${BRAND.NAME} uses it there.` : "")}
                </span>
                <button
                  type="button"
                  className="kit-btn"
                  data-size="xs"
                  disabled={Boolean(reason) || spending}
                  onClick={() => {
                    clearOutcome();
                    setConfirming(key);
                  }}
                >
                  Use one
                </button>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

/**
 * The confirm step, in place of the action row: what the limit is now, what it
 * becomes, and two plain choices. "Save for later" has the focus, so a stray
 * Enter keeps the reset.
 */
function ResetConfirm({
  kind,
  preview,
  spending,
  onCancel,
  onConfirm,
}: {
  kind: UsageResetCreditKind | null;
  preview: ReturnType<typeof resetCreditPreview>;
  spending: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  const titleId = useId();
  useEffect(() => {
    cancelRef.current?.focus();
  }, []);
  return (
    <div
      className="usage-reset-confirm"
      role="group"
      aria-labelledby={titleId}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          onCancel();
        }
      }}
    >
      <p id={titleId} className="usage-reset-confirm-title">
        Use {resetKindSpoken(kind)} now?
      </p>
      {preview ? <ResetPreview preview={preview} /> : null}
      <div className="usage-reset-confirm-actions">
        <button ref={cancelRef} type="button" className="kit-btn kit-btn-ghost" data-size="xs" onClick={onCancel} disabled={spending}>
          Save for later
        </button>
        <button type="button" className="kit-btn kit-btn-primary" data-size="xs" onClick={onConfirm} disabled={spending}>
          {spending ? "Using…" : "Use now"}
        </button>
      </div>
    </div>
  );
}

/**
 * The limit before and after, as one bar and one line, in "left" like every
 * meter above it. The room that comes back is drawn in its own tint, so "what
 * does this give me" is answered before the words are read.
 */
function ResetPreview({ preview }: { preview: NonNullable<ReturnType<typeof resetCreditPreview>> }) {
  const { leftBefore, leftAfter } = preview;
  const back = Math.max(0, leftAfter - leftBefore);
  return (
    <div className="usage-reset-preview">
      <div className="usage-reset-preview-line">
        <span>{preview.limit}</span>
        <span className="usage-reset-preview-nums">
          {leftBefore}% left <span aria-hidden>→</span>
          <span className="sr-only"> becomes </span>{" "}
          <b>{preview.approximate ? "about " : ""}{leftAfter}% left</b>
        </span>
      </div>
      <div className="usage-reset-preview-bar" aria-hidden>
        <span className="usage-reset-preview-kept" style={{ width: `${leftBefore}%` }} />
        <span className="usage-reset-preview-back" style={{ width: `${back}%` }} />
      </div>
    </div>
  );
}
