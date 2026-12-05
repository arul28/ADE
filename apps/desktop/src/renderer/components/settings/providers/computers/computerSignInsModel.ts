/**
 * Which accounts a provider has, and which computers each one is on, as data.
 * It only shows; `useAccountComputers` changes it.
 *
 * The sources, and nothing else:
 *  - a computer's own `provider_logins.status` (its local state, through its
 *    pin), and for Claude and Codex its accounts (`provider_instances.list`);
 *  - the account's sign-ins and DAEX Cloud's picks and passes, from the
 *    account read this computer makes. DAEX Cloud is never asked: a read must
 *    not wake a cloud computer.
 * A computer that can't be asked (offline, unreachable, no answer) shows only
 * the sign-ins it saved to the account, marked last known. Never a guess shown
 * as fact, and "offline" is never worded as "not signed in".
 *
 * A computer that isn't listed (deleted, or not the person's any more) is never
 * named: its sign-ins are "saved to your account", and add nothing to a count
 * when no listed computer has them. Sign-ins that name nobody are one row, not
 * an account each.
 *
 * Pure: no reads, no React.
 */
import { isProviderInstanceProvider, PROVIDER_ACCOUNT_SIGNED_IN_NO_EMAIL, type ProviderInstance } from "../../../../../shared/types/providerInstances";
import {
  accountIdentityOf,
  isClaudePassKey,
  type ProviderLoginProvider,
  type ProviderLoginSignIn,
  type ProviderLoginStatus,
} from "../../../../../shared/types/providerLogins";
import { cloudChoiceKey } from "../../../../../shared/providerLoginsCloudSetting";
import { formatPiProviderLabel } from "../../../../../shared/modelRegistry";
import { WHERE_AS_BEFORE_KEY, whereAllowsMachine } from "../../../../../shared/whereScope";
import { BRAND } from "../../../../../shared/brand";
import { agoText } from "../cloud/adeCloudTime";
import { GONE_COMPUTER_NAME, signInOriginName } from "../cloud/adeCloudSignInModel";
import type { ProviderStatusView } from "../types";

export type SignInComputer = {
  /** The Settings machine id; `ADE_CLOUD_PLACE_ID` for DAEX Cloud. */
  id: string;
  name: string;
  kind: "this" | "own" | "cloud";
  online: boolean;
  /** From the account's machine list; null when unknown. */
  lastSeenAt: number | null;
  /** The account machine key, to match a sign-in's origin. */
  machineKey: string | null;
  /** For its tile; "unknown" when nothing says. */
  platform: "mac" | "windows" | "linux" | "unknown";
};

/** What asking one computer gave. DAEX Cloud is never asked. */
export type ComputerRead =
  | { state: "loading" }
  | { state: "ok"; status: ProviderLoginStatus; instances: ProviderInstance[] | null }
  /** Asked, and no answer (an error, a timeout, an older DAEX). */
  | { state: "failed" }
  /** Not asked: offline, or nothing reaches it from this window. */
  | { state: "offline" }
  | { state: "unreachable" };

/** `login`: a Claude or Codex login with no email (an API key), an account of its own. */
type AccountKind = "account" | "login" | "github" | "key" | "pass";

/** One account as one computer has it. */
export type HeldAccount = {
  /** The same account on two computers has the same id. */
  id: string;
  kind: AccountKind;
  /** The email or user; null when the sign-in names nobody. */
  name: string | null;
  /** "xAI" for a Pi place; null otherwise. */
  group: string | null;
  /** Vault keys, to match the account's sign-in cards. */
  keys: string[];
  /** How it got there: "Signed in here", "Copied from MacBook". */
  how: string;
  /** Signed in on that computer itself, not copied to it. */
  own: boolean;
  note: string | null;
};

/**
 * Why a computer has no account to show. Computers with the same label share
 * one phrase; `kind` is what the words mean:
 *  - `none`: it answered, and has none.
 *  - `unsure`: it answered, and can't say.
 *  - `unasked`: it gave no answer (offline, unreachable, an error).
 *  - `ended`: it has one, and it stopped working.
 *  - `checking`: its answer is on the way.
 * `many` is the label after a count: "6 computers offline".
 */
export type ComputerGap = { kind: "none" | "unsure" | "unasked" | "ended" | "checking"; label: string; many: string; detail: string | null; note: string | null };

export type ComputerRow = {
  computer: SignInComputer;
  held: HeldAccount[];
  gap: ComputerGap | null;
  /** `held` is what the account kept from it, not what it has now. */
  lastKnown: boolean;
};

export type AccountPlace = { computer: SignInComputer; how: string; /** Signed in there itself, not copied. */ own?: boolean; note: string | null; lastKnown: boolean };

export type ProviderAccount = {
  id: string;
  kind: AccountKind;
  title: string;
  /** False when no sign-in of it names an account. */
  named: boolean;
  group: string | null;
  keys: string[];
  /** Empty: only a copy in the account has it. */
  places: AccountPlace[];
};

export type ClaudePassLine = { key: string; title: string; detail: string | null };

export type ProviderAccounts = {
  accounts: ProviderAccount[];
  passes: ClaudePassLine[];
  /** Where the Claude passes are in use (DAEX Cloud, or nowhere). */
  passPlaces: AccountPlace[];
  /** One per label, with each computer's own detail. */
  gaps: Array<Omit<ComputerGap, "detail"> & { computers: Array<{ computer: SignInComputer; detail: string | null }> }>;
};

/** What the provider itself reports on a computer (`providerSignedIn`); never set when it can't tell. */
export type LiveSignIn = { signedIn: boolean; account: string | null };

type Names = (signIn: Pick<ProviderLoginSignIn, "origin">) => string;

/** How an account got to a computer; null: it was signed in there. */
function cameBy(how: string | null): Pick<HeldAccount, "how" | "own"> {
  return { how: how ?? "Signed in here", own: how == null };
}

const OWN_STATES = new Set(["captured", "written_back", "other_owner_newer"]);
const OWN_KEPT_HERE: Record<string, string> = {
  account_refused: "Only on this computer: your account didn't take a copy.",
  too_large: "Only on this computer: it is too large to copy.",
  removed_from_account: "Only on this computer: you removed the copy from your account.",
  unreadable: `${BRAND.NAME} couldn't read it.`,
  account_unreadable: `${BRAND.NAME} can't read the copy in your account.`,
};

/** What a person calls it: "This computer", or its name. */
export function computerLabel(computer: SignInComputer): string {
  return computer.kind === "this" ? "This computer" : computer.name;
}

/** The same inside a sentence. */
export function computerWords(computer: SignInComputer): string {
  return computer.kind === "this" ? "this computer" : computerLabel(computer);
}

/** These sign in once on each computer: their login can't be copied. */
export function signsInOnEach(provider: ProviderLoginProvider): boolean {
  return provider === "claude" || provider === "copilot" || provider === "muse";
}

/** More names than this read as a count. */
export const NAMES_SHOWN = 2;

/** A computer's name inside a sentence: "from this computer", not "from This computer". */
function inSentence(name: string): string {
  return name === "This computer" ? "this computer" : name;
}

/**
 * The same account: equal ids, or one of them is the email alone. A Codex
 * account is its email and its workspace, which an older DAEX doesn't give.
 */
function sameAccountId(a: string, b: string): boolean {
  return a === b || a.startsWith(`${b}\u0000`) || b.startsWith(`${a}\u0000`);
}

function signInName(signIn: Pick<ProviderLoginSignIn, "provider" | "slot" | "account">): string | null {
  const email = signIn.account?.email?.trim();
  if (email) return email;
  const id = signIn.account?.id?.trim();
  // Codex's id is a workspace id, not something a person knows.
  return id && signIn.provider !== "codex" ? id : null;
}

/** The same account has one id on every computer, and so do the sign-ins that name nobody. */
function accountIdIn(provider: ProviderLoginProvider, slot: string, account: Parameters<typeof accountIdentityOf>[1]): string {
  const identity = accountIdentityOf(provider, account) ?? "unnamed";
  return isProviderInstanceProvider(provider) ? identity : `${cloudChoiceKey(provider, slot)}|${identity}`;
}

function signInId(signIn: ProviderLoginSignIn): string {
  return accountIdIn(signIn.provider, signIn.slot, signIn.account);
}

/** A computer's Codex accounts besides its main one, as the sign-ins they are. DAEX Cloud never uses them. */
function extraCodexSignIns(status: ProviderLoginStatus): ProviderLoginSignIn[] {
  return (status.codexAccounts ?? []).map(({ key, account, origin, where }) => ({
    key, account, where, provider: "codex", slot: "extra", class: "renewing",
    origin: { platform: "", thisComputer: false, ...origin },
    capturedAt: null, renewedAt: null, renewedBy: null, expiresAt: null, onForCloud: false, inUseOnCloud: false,
  }));
}

export function signInsOf(status: ProviderLoginStatus | null, provider: ProviderLoginProvider): ProviderLoginSignIn[] {
  if (!status) return [];
  return [...status.signIns, ...(provider === "codex" ? extraCodexSignIns(status) : [])].filter((signIn) =>
    signIn.provider === provider
    && !isClaudePassKey(signIn.key)
    && !(provider === "pi" && signIn.slot === "anthropic"));
}

/**
 * Whether a computer that can't be asked will have an account when it is back,
 * by the computers the person chose for it. Null: nothing was chosen for it.
 */
export function chosenFor(signIns: readonly ProviderLoginSignIn[], machineKey: string): boolean | null {
  const answers = signIns.map(({ where }) => {
    if (!where) return null;
    if (where.machines.includes(WHERE_AS_BEFORE_KEY)) return where.machines.includes(machineKey) ? false : null;
    return whereAllowsMachine(where, machineKey, false);
  });
  // Any copy of the account is enough.
  return answers.includes(true) ? true : answers.includes(null) || !answers.length ? null : false;
}

function heldSignIn(signIn: ProviderLoginSignIn, how: string | null, note: string | null = null): HeldAccount {
  return {
    id: signInId(signIn),
    kind: signIn.provider === "copilot" && signIn.slot === "gh" ? "github" : "account",
    name: signInName(signIn),
    group: signIn.provider === "pi" ? formatPiProviderLabel(signIn.slot) : null,
    keys: [signIn.key],
    ...cameBy(how),
    note,
  };
}

function instanceAccountId(instance: ProviderInstance): string {
  const { email = null, id = null } = instance.account ?? {};
  return accountIdIn(instance.provider, "", { email, id });
}

/** The account an entry of the Accounts panel is; undefined when it is none of these. */
export function accountOfInstance(accounts: readonly ProviderAccount[], instance: ProviderInstance, computerId: string): ProviderAccount | undefined {
  const id = instanceAccountId(instance);
  return accounts.find((account) => account.id === id)
    ?? accounts.find((account) => sameAccountId(account.id, id) && account.places.some((place) => place.computer.id === computerId));
}

// ── One computer ─────────────────────────────────────────────────────────

const SAVED_KEY: HeldAccount = { id: "saved-key", kind: "key", name: "Saved API key", group: null, keys: [], ...cameBy("From your account"), note: null };

function gap(kind: ComputerGap["kind"], label: string, detail: string | null = null, note: string | null = null, many = label.charAt(0).toLowerCase() + label.slice(1)): ComputerGap {
  return { kind, label, many, detail, note };
}

/** Why nothing newer is known about a computer, the same for every provider. */
export function noAnswerGap(computer: SignInComputer, read: Exclude<ComputerRead, { state: "ok" }>, now: number): ComputerGap {
  if (read.state === "loading") return gap("checking", "Checking");
  if (read.state === "offline") return gap("unasked", "Offline", computer.lastSeenAt != null ? `last seen ${agoText(computer.lastSeenAt, now)}` : null);
  return gap("unasked", read.state === "unreachable" ? "Can't be reached from here" : "Didn't answer");
}

/** A computer that can't be asked: the sign-ins it saved to the account, and why nothing newer is known. */
function unaskedRow(
  provider: ProviderLoginProvider,
  computer: SignInComputer,
  read: Exclude<ComputerRead, { state: "ok" }>,
  account: ProviderLoginStatus | null,
  now: number,
): ComputerRow {
  const why = noAnswerGap(computer, read, now);
  if (read.state === "loading") return { computer, held: [], gap: why, lastKnown: false };
  const saved = computer.machineKey
    ? signInsOf(account, provider).filter((signIn) => signIn.origin.machineKey === computer.machineKey)
    : [];
  return {
    computer,
    held: saved.map((signIn) => heldSignIn(signIn, "Signed in there when last online")),
    gap: why,
    lastKnown: true,
  };
}

function cloudRow(provider: ProviderLoginProvider, computer: SignInComputer, account: ProviderLoginStatus | null, names: Names): ComputerRow {
  const row = (held: HeldAccount[], why: ComputerGap | null): ComputerRow => ({ computer, held, gap: why, lastKnown: false });
  if (!account) return row([], gap("checking", "Checking"));
  if (!account.cloud.enabled) return row([], gap("none", "Sign-ins turned off"));
  // Claude's passes are their own row (`providerAccounts`).
  if (provider === "claude") return row([], activePasses(account).length ? null : gap("none", "No Claude pass"));
  const savedKey = Object.entries(account.cloud.inUse).some(([place, key]) =>
    key === "key" && (place === provider || place.startsWith(`${provider}:`)));
  const held = signInsOf(account, provider)
    .filter((signIn) => signIn.inUseOnCloud)
    .map((signIn) => heldSignIn(signIn, `Copied from ${inSentence(names(signIn))}`));
  if (savedKey) held.push(SAVED_KEY);
  if (provider === "copilot" && !held.length && account.providers.find((entry) => entry.provider === provider)?.gitHubLogin) {
    held.push({ id: accountIdIn(provider, "", null), kind: "github", name: null, group: null, keys: [], ...cameBy("Uses your GitHub login"), note: null });
  }
  if (held.length) return row(held, null);
  return row([], provider === "muse" ? gap("unsure", "Signs in separately", null, null, "with their own sign-in") : gap("none", "Not signed in"));
}

/** Claude and Codex: that computer's working accounts, and how its own login got there. */
function instanceRow(
  provider: ProviderLoginProvider,
  computer: SignInComputer,
  instances: ProviderInstance[],
  base: HeldAccount | null,
  status: ProviderLoginStatus,
  names: Names,
): ComputerRow {
  const held = new Map<string, HeldAccount>();
  let anyBroken = false;
  for (const instance of instances) {
    if (instance.provider !== provider) continue;
    // A computer whose saved login is broken must never show as signed in.
    if (instance.loginBroken === true) {
      anyBroken = true;
      continue;
    }
    if (!instance.signedIn) continue;
    const read = instanceAccountId(instance);
    const own = base != null && sameAccountId(base.id, read) ? base : null;
    const email = instance.account?.email?.trim() || null;
    // The longer of the two names the workspace too.
    let id = own && own.id.length > read.length ? own.id : read;
    // Two logins with no email are two accounts.
    for (let count = 2; !email && held.has(id); count += 1) id = `${read}:${count}`;
    if (held.has(id)) continue;
    const extra = provider === "codex" ? status.codexAccounts?.find((entry) => entry.instanceId === instance.id) : undefined;
    const copied = extra?.origin.machineKey && computer.machineKey && extra.origin.machineKey !== computer.machineKey
      ? `Copied from ${inSentence(names({ origin: { platform: "", thisComputer: false, ...extra.origin } }))}`
      : null;
    held.set(id, {
      id,
      kind: email ? "account" : "login",
      name: email ?? PROVIDER_ACCOUNT_SIGNED_IN_NO_EMAIL,
      group: null,
      keys: own?.keys ?? (extra ? [extra.key] : []),
      ...(own ? { how: own.how, own: own.own } : cameBy(copied)),
      note: own?.note ?? null,
    });
  }
  const rowGap = anyBroken
    ? gap("ended", "Needs a new sign-in", null, null, "with an old sign-in")
    : held.size ? null : gap("none", "Not signed in");
  return { computer, held: [...held.values()], gap: rowGap, lastKnown: false };
}

function askedRow(
  provider: ProviderLoginProvider,
  computer: SignInComputer,
  status: ProviderLoginStatus,
  account: ProviderLoginStatus | null,
  names: Names,
): ComputerRow {
  const row = (held: HeldAccount[], why: ComputerGap | null): ComputerRow => ({ computer, held, gap: why, lastKnown: false });
  const entry = status.providers.find((candidate) => candidate.provider === provider) ?? null;
  if (!entry) return row([], gap("unsure", "Not checked", null, `Update ${BRAND.NAME} there to see this.`));
  const { state, key } = entry.local;
  const found = key
    ? status.signIns.find((signIn) => signIn.key === key) ?? account?.signIns.find((signIn) => signIn.key === key) ?? null
    : null;
  const unnamed = (how: string | null, note: string | null): HeldAccount => ({
    id: accountIdIn(provider, "", null), kind: "account", name: null, group: null, keys: key ? [key] : [], ...cameBy(how), note,
  });
  const own = entry.ownLogin;
  if (own?.signedIn) {
    const name = own.account?.trim() || null;
    return row([{ id: accountIdIn(provider, "", { email: null, id: name }), kind: "account", name, group: null, keys: [], ...cameBy(null), note: null }], null);
  }
  if (own && provider === "muse") return row([], gap("none", "Not signed in"));
  // Without a login of its own, Copilot uses the GitHub CLI's.
  if (provider === "copilot" && !OWN_STATES.has(state)) {
    const gh = entry.ghCli ?? null;
    if (gh?.present) {
      const user = gh.user?.trim() || null;
      return row([{
        id: accountIdIn(provider, "", { email: null, id: user }),
        kind: "github",
        name: user,
        group: null,
        keys: [],
        ...cameBy(null),
        note: null,
      }], null);
    }
    return row([], gh && own ? gap("none", "Not signed in") : gap("unsure", "Not checked"));
  }
  if (OWN_STATES.has(state)) {
    // Pi keeps one sign-in per model provider; the local state names only one of them.
    const more = provider === "pi"
      ? signInsOf(status, provider).filter((signIn) => signIn.origin.thisComputer && signIn.key !== key && !status.offHere?.some((off) => off.key === signIn.key))
      : [];
    return row([found ? heldSignIn(found, null) : unnamed(null, null), ...more.map((signIn) => heldSignIn(signIn, null))], null);
  }
  if (state in OWN_KEPT_HERE) {
    const note = OWN_KEPT_HERE[state]!;
    return row([found ? heldSignIn(found, null, note) : unnamed(null, note)], null);
  }
  if (state === "from_account") {
    return row([found ? heldSignIn(found, `Copied from ${inSentence(names(found))}`) : unnamed("Copied from your account", null)], null);
  }
  if (state === "os_store") {
    return row([unnamed(null, provider === "antigravity"
      ? "Only on this computer. It is copied only when you allow it there."
      : "Only on this computer: it is in the system keychain.")], null);
  }
  if (state === "from_saved_key") {
    return row([SAVED_KEY], null);
  }
  if (state === "not_signed_in") return row([], gap("none", "Not signed in"));
  if (state === "settling") return row([], gap("checking", "Checking"));
  if (entry.carry !== "carried") return row([], gap("unsure", "Signs in separately", null, entry.message, "with their own sign-in"));
  return row([], gap("unsure", "Not checked", null, status.thisComputer.message));
}

/** What the provider itself says on that computer (`live`) counts over "not checked" and "not signed in". */
function withLive(row: ComputerRow, provider: ProviderLoginProvider, live: LiveSignIn | null): ComputerRow {
  if (!live) return row;
  if (!live.signedIn) {
    if (row.gap?.kind === "unsure") return { ...row, gap: gap("none", "Not signed in", null, row.gap.note) };
    // Claude's and Codex's accounts each say it themselves.
    return isProviderInstanceProvider(provider) || !row.held.length ? row
      : { ...row, held: [], gap: gap("ended", "Needs a new sign-in", null, null, "with an old sign-in"), lastKnown: false };
  }
  const named = live.account && provider !== "pi"
    ? { id: accountIdIn(provider, "", { email: live.account, id: null }), name: live.account }
    : null;
  const unnamed = { id: accountIdIn(provider, "", null), name: null };
  const held = row.held.length
    ? row.held.map((entry) => ({
        ...entry,
        // A sign-in the account has no copy of, and can't name.
        ...(named && !entry.name && entry.kind === "account" && !entry.keys.length ? named : null),
        ...(row.lastKnown ? cameBy(null) : null),
      }))
    : [{ ...(named ?? unnamed), kind: "account" as const, group: null, keys: [], ...cameBy(null), note: null }];
  // Multi-account providers can have a broken account alongside a working one
  // on this computer; keep the broken-account gap visible instead of clearing it.
  const nextGap = isProviderInstanceProvider(provider) && row.gap?.kind === "ended" ? row.gap : null;
  return { ...row, held, gap: nextGap, lastKnown: false };
}

/** What one computer has. `live`: what the provider itself says there. */
export function computerRow(
  provider: ProviderLoginProvider,
  computer: SignInComputer,
  read: ComputerRead,
  account: ProviderLoginStatus | null,
  names: Names,
  now: number,
  live: LiveSignIn | null = null,
): ComputerRow {
  const row = readRow(provider, computer, read, account, names, now);
  return read.state === "loading" ? row : withLive(row, provider, live);
}

function readRow(
  provider: ProviderLoginProvider,
  computer: SignInComputer,
  read: ComputerRead,
  account: ProviderLoginStatus | null,
  names: Names,
  now: number,
): ComputerRow {
  if (computer.kind === "cloud") return cloudRow(provider, computer, account, names);
  if (read.state !== "ok") return unaskedRow(provider, computer, read, account, now);
  if (!isProviderInstanceProvider(provider)) return askedRow(provider, computer, read.status, account, names);
  const own = provider === "codex" ? askedRow(provider, computer, read.status, account, names) : null;
  if (read.instances) return instanceRow(provider, computer, read.instances, own?.held[0] ?? null, read.status, names);
  return own ?? { computer, held: [], gap: gap("unsure", "Not checked"), lastKnown: false };
}

// ── Every computer, by account ───────────────────────────────────────────

function activePasses(account: ProviderLoginStatus) {
  return (account.claudePasses ?? []).flatMap((pass) => (!pass.unreadable && pass.on && pass.state !== "ended" ? [pass] : []));
}

export function accountTitle(held: Pick<HeldAccount, "kind" | "name">): string {
  if (held.kind === "github") return held.name ? `GitHub login (${held.name})` : "GitHub login";
  return held.name ?? "Signed in";
}

/** Each account once, with the computers it is on. */
export function providerAccounts({
  provider,
  computers,
  reads,
  account,
  names,
  now,
  live,
}: {
  provider: ProviderLoginProvider;
  computers: readonly SignInComputer[];
  reads: ReadonlyMap<string, ComputerRead>;
  account: ProviderLoginStatus | null;
  names: Names;
  now: number;
  /** The provider's own answer on this computer. */
  live: LiveSignIn | null;
}): ProviderAccounts {
  const rows = computers.map((computer) =>
    computerRow(provider, computer, reads.get(computer.id) ?? { state: "loading" }, account, names, now, computer.kind === "this" ? live : null));
  const ids = new Set([...rows.flatMap((row) => row.held.map((held) => held.id)), ...signInsOf(account, provider).map(signInId)]);
  // An email with no workspace is the one account of that email; with several, it is its own row.
  const githubIds = new Set(rows.flatMap((row) => row.held.flatMap((held) => (held.kind === "github" && held.name ? [held.id] : []))));
  const accountId = (id: string, kind?: AccountKind): string => {
    // The account's copy of the GitHub login names nobody: with one login on the computers, it is that one.
    if (kind === "github" && !githubIds.has(id) && githubIds.size === 1) return [...githubIds][0]!;
    const longer = [...ids].filter((other) => other !== id && other.startsWith(`${id}\u0000`));
    return longer.length === 1 ? longer[0]! : id;
  };
  const accounts = new Map<string, ProviderAccount>();
  const add = (held: HeldAccount, place: AccountPlace | null) => {
    const id = accountId(held.id, held.kind);
    const known = accounts.get(id);
    if (!known) {
      accounts.set(id, { id, kind: held.kind, title: accountTitle(held), named: held.name != null, group: held.group, keys: [...held.keys], places: place ? [place] : [] });
      return;
    }
    if (!known.named && held.name) Object.assign(known, { kind: held.kind, title: accountTitle(held), named: true });
    known.keys.push(...held.keys.filter((key) => !known.keys.includes(key)));
    if (place && !known.places.some((entry) => entry.computer.id === place.computer.id)) known.places.push(place);
  };
  for (const row of rows) {
    // Seen from another computer, "here" would be the one in front of the person.
    const how = (held: HeldAccount) => (held.own && row.computer.kind !== "this" ? "Signed in there" : held.how);
    for (const held of row.held) add(held, { computer: row.computer, how: how(held), own: held.own, note: held.note, lastKnown: row.lastKnown });
  }
  // Every copy in the account, from a listed computer or not, is one of these accounts.
  for (const signIn of signInsOf(account, provider)) add(heldSignIn(signIn, null), null);

  const gaps = new Map<string, ProviderAccounts["gaps"][number]>();
  for (const { computer, gap: why } of rows) {
    if (!why) continue;
    const { detail, ...rest } = why;
    const same = gaps.get(why.label);
    if (same) same.computers.push({ computer, detail });
    else gaps.set(why.label, { ...rest, computers: [{ computer, detail }] });
  }

  const passes = provider === "claude" && account
    ? (account.claudePasses ?? []).flatMap((pass): ClaudePassLine[] => (pass.unreadable || pass.state === "ended" ? [] : [{
        key: pass.key,
        title: pass.email ?? pass.label ?? "Claude pass",
        detail: [pass.madeOnLabel ? `Approved on ${inSentence(pass.madeOnLabel)}` : null, pass.on ? null : "off"].filter(Boolean).join(", ") || null,
      }]))
    : [];
  const cloud = computers.find((computer) => computer.kind === "cloud") ?? null;
  return {
    accounts: [...accounts.values()],
    passes,
    passPlaces: provider === "claude" && cloud && account?.cloud.enabled && activePasses(account).length
      ? [{ computer: cloud, how: "Uses these passes", note: null, lastKnown: false }]
      : [],
    gaps: [...gaps.values()],
  };
}

/** A provider in one line: how many accounts it has, and the computers with one. */
export type ProviderWhere = {
  accounts: number;
  computers: SignInComputer[];
  /** A computer has not answered yet. */
  checking: boolean;
  /** A computer answered, and can't say whether this provider is signed in there. */
  unsure: boolean;
  /** The sign-in on this computer stopped working. */
  ended: boolean;
};

/**
 * The accounts a count stands for, on every page: one a listed computer has.
 * A sign-in that names nobody counts only when no account is named beside it:
 * it may be one of those.
 */
export function countedAccounts(accounts: readonly ProviderAccount[]): ProviderAccount[] {
  const held = accounts.filter((account) => account.kind !== "key" && account.places.length > 0);
  return held.filter((account) => account.named || !held.some((other) => other.named && other.group === account.group));
}

export function providerWhere({ accounts, passPlaces, gaps }: ProviderAccounts, listed: readonly SignInComputer[]): ProviderWhere {
  const found = new Map<string, SignInComputer>();
  for (const { computer } of [...accounts.flatMap((account) => account.places), ...passPlaces]) found.set(computer.id, computer);
  const hasWorkingOn = new Set(found.keys());
  return {
    accounts: countedAccounts(accounts).length,
    // The same order on every card.
    computers: [...listed.filter((computer) => found.delete(computer.id)), ...found.values()],
    ended: gaps.some((entry) => entry.kind === "ended"
      && entry.computers.some(({ computer }) => computer.kind === "this" && !hasWorkingOn.has(computer.id))),
    checking: gaps.some((entry) => entry.kind === "checking"),
    unsure: gaps.some((entry) => entry.kind === "unsure"
      && entry.computers.some(({ computer }) => computer.kind === "own")),
  };
}

/** The computers a provider is signed in on, as its card and its page both say it. `state`: what it says on this computer. */
export function signedInWhere(where: ProviderWhere, state: ProviderStatusView["state"]): {
  computers: SignInComputer[];
  /** `computers` less this one. */
  elsewhere: SignInComputer[];
  /** Its sign-in on this computer stopped working. */
  again: boolean;
} {
  const elsewhere = where.computers.filter((computer) => computer.kind !== "this");
  const again = where.ended || (state === "sign-in" && elsewhere.length < where.computers.length);
  return { computers: again ? elsewhere : where.computers, elsewhere, again };
}

/** The computer a sign-in came from, as the person knows it now: never the host name of one that is gone. */
export function originNames(machineNames: ReadonlyMap<string, string>): Names {
  const known = new Set(machineNames.values());
  return ({ origin }) => {
    const name = signInOriginName(origin);
    if (name === BRAND.CLOUD_NAME) return name;
    const now = origin.machineKey ? machineNames.get(origin.machineKey) : undefined;
    return now ?? (known.has(name) || origin.thisComputer ? name : GONE_COMPUTER_NAME);
  };
}
