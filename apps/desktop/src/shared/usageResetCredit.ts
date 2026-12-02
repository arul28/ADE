import type {
  UsageResetCreditBlock,
  UsageResetCreditGroup,
  UsageResetCreditKind,
  UsageResetCreditResult,
} from "./types";

/**
 * What spending a reset credit did, in the user's words.
 *
 * Shared because two surfaces phrase the same four outcomes — the usage popup's
 * account row and the chat's "a reset credit is banked" notice — and a person
 * who clicks one after the other must not be told two different things about
 * the same server answer.
 */
export const RESET_CREDIT_OUTCOME_TEXT = {
  reset: "Reset applied. Your windows have cleared.",
  nothingToReset: "Nothing to reset right now.",
  noCredit: "No reset credit left.",
  alreadyRedeemed: "That credit was already redeemed.",
  failure: "Could not use the reset credit.",
} as const;

/**
 * A host that cannot spend credits answers with its own sentence, either with
 * no status at all or with the catch-all `failure`. Either way that sentence is
 * shown verbatim — "That Codex account is not signed in on this computer." says
 * what to do next, where the generic failure line says nothing — and a reset
 * that did not happen is never reported as one.
 *
 * The same tolerance covers the wire: a newer host may name a status this build
 * has never heard of, and an unrecognized name must never be read as an applied
 * reset. It falls through to the host's own sentence, then to `ok` — which only
 * a host that really did spend the credit sets — and finally to the generic
 * failure line. `workResetCreditOutcomeText` on iOS mirrors this fallthrough.
 */
export type ResetCreditOutcomeKey =
  | keyof typeof RESET_CREDIT_OUTCOME_TEXT
  /** The host answered with its own sentence; there is no table entry for it. */
  | "hostMessage";

/**
 * Which of the outcomes this answer is — decided once, from the wire value, so
 * every caller branches on the same verdict instead of re-deriving it (or, far
 * worse, comparing the rendered sentence).
 */
export function resetCreditOutcomeKey(
  result: UsageResetCreditResult | null,
): ResetCreditOutcomeKey {
  const status = result?.status;
  // `failure` is the "something went wrong" bucket, so it never outranks the
  // host's own explanation; the four real outcomes always phrase themselves.
  // `Object.hasOwn`, not `in`: the status is a wire value, and `in` also
  // answers true for every inherited key, so a host naming `toString` or
  // `constructor` would resolve to a function rather than a sentence.
  if (status && status !== "failure" && Object.hasOwn(RESET_CREDIT_OUTCOME_TEXT, status)) {
    return status;
  }
  if (result && !result.ok && result.message?.trim()) return "hostMessage";
  if (result?.ok && status !== "failure") return "reset";
  return "failure";
}

/**
 * The outcome in the user's words. `kind` is the kind of reset the person
 * spent, when the surface knows it: a Fable reset gives back only Fable's
 * share, and "your windows have cleared" would be false for it.
 */
export function resetCreditOutcomeText(
  result: UsageResetCreditResult | null,
  kind?: UsageResetCreditKind,
): string {
  const key = resetCreditOutcomeKey(result);
  if (key === "hostMessage") {
    return result?.message?.trim() ?? RESET_CREDIT_OUTCOME_TEXT.failure;
  }
  if (key === "reset" && kind) return RESET_KIND_DONE_TEXT[kind];
  return RESET_CREDIT_OUTCOME_TEXT[key];
}

// ── What each kind of reset is and does ─────────────────────────────
//
// One table for every surface (the usage popover, Settings, the web client,
// and `ResetCreditKindText` on iOS), so a reset is never called two things.
// The names follow Claude Code's own ("Fable reset", "5-hour reset").

/** Every kind, in the order a panel lists them. The one list of kinds. */
export const RESET_KIND_ORDER: readonly UsageResetCreditKind[] = ["fable", "session", "weekly", "full"];

/** The name of one reset of this kind. */
export const RESET_KIND_NAME: Record<UsageResetCreditKind, string> = {
  fable: "Fable reset",
  session: "5-hour reset",
  weekly: "Weekly reset",
  full: "Full reset",
};

/** What one reset of this kind does, in one or two short sentences. */
export const RESET_KIND_EFFECT: Record<UsageResetCreditKind, string> = {
  fable: "Gives back what Fable used this week. It does not reset the whole week.",
  session: "Clears your 5-hour limit.",
  weekly: "Clears your weekly limit.",
  full: "Clears your 5-hour and weekly limits.",
};

/** "a Fable reset", "a 5-hour reset": the kind inside a sentence. */
const RESET_KIND_SPOKEN: Record<UsageResetCreditKind, string> = {
  fable: "a Fable reset",
  session: "a 5-hour reset",
  weekly: "a weekly reset",
  full: "a full reset",
};

/**
 * The name, the effect and the in-sentence name of a kind. `null` is a reset
 * from an older host that sent only a count: its kind is unknown.
 */
export function resetKindName(kind: UsageResetCreditKind | null): string {
  return kind ? RESET_KIND_NAME[kind] : "Limit reset";
}

export function resetKindSpoken(kind: UsageResetCreditKind | null): string {
  return kind ? RESET_KIND_SPOKEN[kind] : "a limit reset";
}

/** The effect, with the size of a Fable reset when the host knows it. */
export function resetKindEffect(kind: UsageResetCreditKind | null, givesBackPercent?: number): string {
  if (!kind) return "Clears this account's limits now.";
  if (kind === "fable" && givesBackPercent !== undefined && givesBackPercent > 0) {
    return `Gives back what Fable used this week, about ${givesBackPercent}% of your weekly limit. It does not reset the whole week.`;
  }
  return RESET_KIND_EFFECT[kind];
}

/** What the person reads after a reset of this kind went through. */
export const RESET_KIND_DONE_TEXT: Record<UsageResetCreditKind, string> = {
  fable: "Fable reset used. What Fable used is back in your weekly limit.",
  session: "5-hour reset used. Your 5-hour limit is clear.",
  weekly: "Weekly reset used. Your weekly limit is clear.",
  full: "Full reset used. Your limits are clear.",
};

/** Why a banked reset cannot be spent now, as one short line. */
export const RESET_BLOCK_TEXT: Record<UsageResetCreditBlock, string> = {
  cooldown: "Cooling down. Try again in a minute.",
  blocked_five_hour: "Can't be used while you're at your 5-hour limit.",
  blocked_seven_day: "Can't be used while you're at your weekly limit.",
  blocked_model: "Can't be used while you're at a model limit.",
  blocked_other: "Can't be used while you're at another limit it doesn't refill.",
  cannot_clear: "Doesn't refill the limit you've reached.",
  needs_limit: "Usable once you reach a limit it refills.",
  paused: "Paused for now.",
  unavailable: "Can't be used right now.",
};

/**
 * The limit a reset of this kind refills, before and after, in percent LEFT
 * like every meter. `used` is each limit's used percent now. A Fable reset
 * gives back its share of the weekly limit; every other kind clears its limit.
 * Null when there is nothing to show (no kind, or no reading of that limit).
 */
export function resetCreditPreview(
  group: { kind: UsageResetCreditKind | null; givesBackPercent?: number },
  used: { fiveHour?: number; weekly?: number },
): { limit: "5-hour" | "Weekly"; leftBefore: number; leftAfter: number; approximate: boolean } | null {
  const left = (usedPercent: number) => 100 - Math.max(0, Math.min(100, Math.round(usedPercent)));
  if (!group.kind) return null;
  if (group.kind === "session") {
    return used.fiveHour === undefined ? null : { limit: "5-hour", leftBefore: left(used.fiveHour), leftAfter: 100, approximate: false };
  }
  if (used.weekly === undefined) return null;
  if (group.kind === "fable") {
    if (group.givesBackPercent === undefined) return null;
    return {
      limit: "Weekly",
      leftBefore: left(used.weekly),
      leftAfter: left(used.weekly - group.givesBackPercent),
      approximate: true,
    };
  }
  return { limit: "Weekly", leftBefore: left(used.weekly), leftAfter: 100, approximate: false };
}

const RESET_KINDS = new Set<UsageResetCreditKind>(RESET_KIND_ORDER);

/** A kind a caller sent over the wire, or undefined for anything else. */
export function resetKindOf(value: unknown): UsageResetCreditKind | undefined {
  return RESET_KINDS.has(value as UsageResetCreditKind) ? value as UsageResetCreditKind : undefined;
}
const RESET_BLOCKS = new Set<UsageResetCreditBlock>(Object.keys(RESET_BLOCK_TEXT) as UsageResetCreditBlock[]);
const MAX_RESET_GROUPS = RESET_KINDS.size;
const MAX_RESET_COUNT = 99;
const MAX_TIMESTAMP_LENGTH = 64;

function boundedTimestamp(value: unknown): string | undefined {
  return typeof value === "string" && value.length <= MAX_TIMESTAMP_LENGTH && Number.isFinite(Date.parse(value))
    ? value
    : undefined;
}

/**
 * How many resets can be spent now and how many wait, over every kind. One
 * count for the row, the report and the phone (`resetCreditCounts` on iOS).
 */
export function resetGroupCounts(
  groups: readonly Pick<UsageResetCreditGroup, "count" | "blocked" | "waiting">[],
): { available: number; waiting: number } {
  let available = 0;
  let waiting = 0;
  for (const group of groups) {
    const waits = group.blocked ? group.count : Math.min(group.count, group.waiting ?? 0);
    available += group.count - waits;
    waiting += waits;
  }
  return { available, waiting };
}

/**
 * Reset groups from a snapshot this code did not build (another machine, a
 * pinned host), checked field by field: an unknown kind or reason drops (a
 * newer host may name one this build has never heard of), counts and
 * percentages are bounded, and at most one group stays `next`. With no
 * spendable reset (`availableCount` 0) no group is spendable either, so a
 * host whose groups and count disagree never offers a spend it will refuse.
 */
export function boundResetCreditGroups(value: unknown, availableCount: number): UsageResetCreditGroup[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<UsageResetCreditKind>();
  let nextTaken = false;
  const out: UsageResetCreditGroup[] = [];
  for (const raw of value.slice(0, MAX_RESET_GROUPS * 2)) {
    if (!raw || typeof raw !== "object") continue;
    const record = raw as Record<string, unknown>;
    const kind = record.kind as UsageResetCreditKind;
    if (!RESET_KINDS.has(kind) || seen.has(kind)) continue;
    const count = record.count;
    if (typeof count !== "number" || !Number.isInteger(count) || count <= 0) continue;
    seen.add(kind);
    const expiresAt = boundedTimestamp(record.expiresAt);
    const givesBack = typeof record.givesBackPercent === "number" && Number.isFinite(record.givesBackPercent)
      ? Math.max(0, Math.min(100, Math.round(record.givesBackPercent)))
      : undefined;
    const claimed = RESET_BLOCKS.has(record.blocked as UsageResetCreditBlock)
      ? record.blocked as UsageResetCreditBlock
      : record.blocked !== undefined || availableCount <= 0 ? "unavailable" : undefined;
    const rawWaiting = record.waiting;
    const waiting = !claimed && typeof rawWaiting === "number" && Number.isInteger(rawWaiting) && rawWaiting > 0
      ? rawWaiting
      : 0;
    // A spendable kind whose every reset waits is not spendable.
    const blocked = claimed ?? (waiting >= count ? "unavailable" : undefined);
    const next = record.next === true && !nextTaken && !blocked;
    if (next) nextTaken = true;
    out.push({
      kind,
      count: Math.min(count, MAX_RESET_COUNT),
      ...(expiresAt ? { expiresAt } : {}),
      ...(givesBack !== undefined ? { givesBackPercent: givesBack } : {}),
      ...(blocked ? { blocked } : {}),
      // Below the bounded count, so a spendable kind keeps one to spend.
      ...(!blocked && waiting > 0 ? { waiting: Math.min(waiting, Math.min(count, MAX_RESET_COUNT) - 1) } : {}),
      ...(next ? { next: true } : {}),
    });
    if (out.length >= MAX_RESET_GROUPS) break;
  }
  return out;
}

