/**
 * What an account row says, computed away from React.
 *
 * The Accounts panel joins two payloads that were built by different services
 * and can disagree: the machine-local instance registry (who is signed in
 * where) and the usage snapshot (how much quota each account has left). The
 * join key is `UsageAccount.instanceId`, never the email — two logins can share
 * an email, and a login whose email cannot be read still has quota. Keeping the
 * join here means the panel renders a row for an instance the snapshot has
 * never heard of instead of dropping it.
 */
import {
  autoStartWindowType,
  providerInstanceHasAccount,
  type ProviderInstance,
  type ProviderInstanceProvider,
} from "../../../../../shared/types/providerInstances";
import type { UsageAccount, UsageSnapshot } from "../../../../../shared/types";
import {
  accountNoticeLine,
  buildAccountRows,
  poolAccounts,
  type AccountLimitRow,
} from "../../../usage/usageLimitModel";

/** The mini usage line's two numbers. Either half can be missing. */
type AccountUsagePercents = {
  fiveHourPercent: number | null;
  weeklyPercent: number | null;
};

/**
 * The usage account this instance's readings came from.
 *
 * `instanceId` is the additive field; a host that predates provider accounts
 * omits it entirely, and on such a host the provider has exactly one identity,
 * so the single account for that provider IS the default instance's account.
 * That fallback is what keeps the numbers on screen during a version skew
 * instead of blanking the row.
 */
function usageAccountFor(
  snapshot: UsageSnapshot | null,
  provider: ProviderInstanceProvider,
  instance: ProviderInstance,
): UsageAccount | null {
  const accounts = snapshot?.accounts ?? [];
  const matched = accounts.find(
    (account) => account.provider === provider && account.instanceId === instance.id,
  );
  if (matched) return matched;
  if (!instance.isDefault) return null;
  const forProvider = accounts.filter((account) => account.provider === provider);
  const unattributed = forProvider.filter((account) => !account.instanceId);
  return unattributed.length === 1 ? unattributed[0]! : null;
}

/** The windows that belong to this instance, by the same rule as the usage line. */
function instanceWindows(
  snapshot: UsageSnapshot | null,
  provider: ProviderInstanceProvider,
  instance: ProviderInstance,
  account: UsageAccount | null,
) {
  return (snapshot?.windows ?? []).filter((window) => {
    if (window.provider !== provider) return false;
    if (window.accountId) return window.accountId === account?.id;
    return instance.isDefault;
  });
}

/**
 * This instance's usage as the usage popover draws it: one meter per window,
 * built by the same model so Settings and the popover cannot disagree about a
 * number. `null` when the snapshot has neither windows nor an account for it.
 */
export function accountLimitRow(
  snapshot: UsageSnapshot | null,
  provider: ProviderInstanceProvider,
  instance: ProviderInstance,
  nowMs: number,
): AccountLimitRow | null {
  const account = usageAccountFor(snapshot, provider, instance);
  const windows = instanceWindows(snapshot, provider, instance, account);
  // An account with no windows yet is still a row (it says why it has none).
  if (windows.length === 0 && !account) return null;
  const views = poolAccounts(account ? [account] : []);
  return buildAccountRows(provider, windows, views, nowMs)[0] ?? null;
}

/**
 * The usage of an account signed in only on another computer, from that
 * computer's reading in this one's snapshot, and when it was read. Read-only:
 * its resets are used on a computer that has the account. Null with no reading.
 */
export function elsewhereLimitRow(
  snapshot: UsageSnapshot | null,
  provider: ProviderInstanceProvider,
  email: string,
  nowMs: number,
): { row: AccountLimitRow; readAt: number | null } | null {
  const key = email.trim().toLowerCase();
  const account = (snapshot?.accounts ?? []).find((entry) =>
    entry.provider === provider && entry.notSignedInHere === true && entry.email?.trim().toLowerCase() === key);
  if (!account) return null;
  const readAt = Date.parse(account.readingFrom?.checkedAt ?? "");
  const { notSignedInHere: _here, readingFrom: _from, resetCredits: _credits, ...own } = account;
  const row = buildAccountRows(provider, (snapshot?.windows ?? []).filter((window) => window.accountId === account.id), poolAccounts([own]), nowMs)[0];
  return row ? { row, readAt: Number.isFinite(readAt) ? readAt : null } : null;
}

/**
 * `5h NN% · wk NN%` for one instance.
 *
 * A window with no `accountId` belongs to the provider's only account, which is
 * how every host before account attribution reported — so it is claimed by the
 * default instance and by nobody else.
 */
function accountUsagePercents(
  snapshot: UsageSnapshot | null,
  provider: ProviderInstanceProvider,
  instance: ProviderInstance,
): AccountUsagePercents {
  const account = usageAccountFor(snapshot, provider, instance);
  const windows = instanceWindows(snapshot, provider, instance, account);
  const pick = (type: "five_hour" | "weekly"): number | null => {
    const found = windows.find((window) => window.windowType === type);
    return found ? Math.round(found.percentUsed) : null;
  };
  return { fiveHourPercent: pick("five_hour"), weeklyPercent: pick("weekly") };
}

function formatAccountUsage(percents: AccountUsagePercents): string | null {
  // Headroom, like the top-bar chip and the usage popup ("19% left"). The
  // snapshot carries consumption, so the row converts once here and every
  // usage surface reads the same way.
  const left = (used: number) => Math.max(0, Math.round(100 - used));
  const parts: string[] = [];
  if (percents.fiveHourPercent != null) parts.push(`5h ${left(percents.fiveHourPercent)}%`);
  if (percents.weeklyPercent != null) parts.push(`wk ${left(percents.weeklyPercent)}%`);
  return parts.length ? `${parts.join(" · ")} left` : null;
}

/**
 * The host's own reason this account has no numbers, said the client's way, or
 * `null`. Absent for a host that predates the field.
 */
function accountUsageNotice(
  snapshot: UsageSnapshot | null,
  provider: ProviderInstanceProvider,
  instance: ProviderInstance,
): string | null {
  const notice = usageAccountFor(snapshot, provider, instance)?.notice;
  return notice ? accountNoticeLine(notice) : null;
}

/**
 * What the account row's usage line says: the numbers, or the host's reason
 * there are none.
 *
 * Numbers first: a throttle is only worth mentioning when it left the row with
 * nothing to show. Composed here — not in the component — so the row renders
 * one string and the join stays next to the two helpers that own it.
 */
export function accountUsageLine(
  snapshot: UsageSnapshot | null,
  provider: ProviderInstanceProvider,
  instance: ProviderInstance,
): string | null {
  return formatAccountUsage(accountUsagePercents(snapshot, provider, instance))
    ?? accountUsageNotice(snapshot, provider, instance);
}

/**
 * True when ADE can auto-start this provider's window and the provider reports
 * that window at all.
 *
 * The toggle is about that window specifically, so a provider ADE has no opener
 * for, or a plan with no such window, must not be offered a control that could
 * never do anything — an inert switch is a promise the product does not keep.
 */
export function providerOffersAutoStart(
  snapshot: UsageSnapshot | null,
  provider: ProviderInstanceProvider,
): boolean {
  const windowType = autoStartWindowType(provider);
  if (!windowType) return false;
  return (snapshot?.windows ?? []).some(
    (window) => window.provider === provider && window.windowType === windowType,
  );
}

/**
 * True when the account's saved login no longer works.
 *
 * `instance.signedIn` only says the config home still names an email, and the
 * email stays after the CLI clears a broken login. The usage poller reads the
 * login itself, so its `signed_out` outranks the email.
 */
export function accountSignedOut(
  snapshot: UsageSnapshot | null,
  provider: ProviderInstanceProvider,
  instance: ProviderInstance,
): boolean {
  if (!instance.signedIn || instance.loginBroken === true) return true;
  return usageAccountFor(snapshot, provider, instance)?.login === "signed_out";
}

/** `email · plan`, whichever halves exist, or the not-signed-in sentence. */
export function accountIdentityLine(instance: ProviderInstance, signedOut = !instance.signedIn): string {
  if (!providerInstanceHasAccount(instance)) return "Not signed in";
  // The card's title is already the email.
  const parts = [signedOut ? "Not signed in" : instance.account?.plan].filter(
    (part): part is string => typeof part === "string" && part.trim().length > 0,
  );
  return parts.length ? parts.join(" · ") : "Signed in";
}
