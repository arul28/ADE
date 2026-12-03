/**
 * Where each sign-in is, as data (stage 1 of the "where" design: it only
 * shows; nothing here changes what is copied, stored or synced).
 *
 * Two answers per provider:
 *  - one row per computer of the account (this one, the person's other
 *    computers, and DAEX Cloud as one row): the account that computer uses
 *    and how it got there;
 *  - for each sign-in, the computers it is on, as one read-only label
 *    ("Everywhere", "Only Work server", "MacBook, Mac Studio",
 *    "Everywhere but Work server").
 *
 * The sources, and nothing else:
 *  - a computer's own `provider_logins.status` (its local state, through its
 *    pin), and for Claude its accounts (`provider_instances.list`);
 *  - the account's sign-ins and DAEX Cloud's picks and passes, from the
 *    account read this computer makes. DAEX Cloud is never asked: a read must
 *    not wake a cloud computer.
 * A computer that can't be asked (offline, unreachable, no answer) shows only
 * what the account says about it: the sign-in it saved there when it was last
 * online, named as such. Never a guess shown as fact.
 *
 * Pure: no reads, no React.
 */
import type { ProviderInstance } from "../../../../../shared/types/providerInstances";
import {
  CLAUDE_PASS_KEY_PREFIX,
  accountIdentityOf,
  isClaudePassKey,
  type ProviderLoginProvider,
  type ProviderLoginSignIn,
  type ProviderLoginStatus,
} from "../../../../../shared/types/providerLogins";
import { cloudChoiceKey } from "../../../../../shared/providerLoginsCloudSetting";
import { BRAND } from "../../../../../shared/brand";
import { agoText } from "../cloud/adeCloudTime";
import { signInOriginName } from "../cloud/adeCloudSignInModel";

/** The 13 providers, in the order the Providers page lists them. Not the subscription proxy: it is not a provider. */
export const WHERE_PROVIDERS: readonly ProviderLoginProvider[] = [
  "claude", "codex", "cursor", "droid", "opencode", "pi", "muse", "qwen", "kimi", "grok", "copilot", "devin", "antigravity",
];

export const DAEX_CLOUD_COMPUTER_ID = "daex-cloud";

export type SignInComputer = {
  /** The Settings machine id; `DAEX_CLOUD_COMPUTER_ID` for DAEX Cloud. */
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
  | { state: "ok"; status: ProviderLoginStatus; claude: ProviderInstance[] | null }
  /** Asked, and no answer (an error, a timeout, an older DAEX). */
  | { state: "failed" }
  /** Not asked: offline, or nothing reaches it from this window. */
  | { state: "offline" }
  | { state: "unreachable" };

/**
 * - `own`: a sign-in made on that computer.
 * - `from`: a sign-in that came from the account (another computer's).
 * - `none`: no sign-in there.
 * - `unknown`: not known now (offline, no answer, not tracked).
 * - `off`: switched off there (DAEX Cloud's sign-ins off).
 */
export type ComputerRowTone = "own" | "from" | "none" | "unknown" | "off";

export type ComputerRow = {
  computer: SignInComputer;
  /** The accounts it uses, as a person reads them (emails, a GitHub user, "Claude pass"). */
  accounts: string[];
  /** How it got there: "Signed in here", "From MacBook", "Not signed in", "Offline, last seen 2 days ago". */
  how: string;
  /** A second, quieter line, or null. */
  note: string | null;
  tone: ComputerRowTone;
  /** The sign-in keys (vault keys, or `claude:<email>`) this computer uses, for the where labels. */
  keys: string[];
};

export type WhereLabel = {
  text: string;
  /** The computers by name, for the label's accessible name. */
  names: string[];
  everywhere: boolean;
};

/** One sign-in, listed once, with where it is. */
export type WhereSignIn = {
  id: string;
  title: string;
  /** "Pi · xAI" for a Pi place; null otherwise. */
  group: string | null;
  sub: string | null;
  keys: string[];
  where: WhereLabel;
};

export type ProviderWhere = {
  provider: ProviderLoginProvider;
  rows: ComputerRow[];
  signIns: WhereSignIn[];
  /** Labels for a set of sign-in keys (one card holds every copy of an account). */
  whereOf: (keys: readonly string[]) => WhereLabel;
};

type Names = (signIn: ProviderLoginSignIn) => string;

function accountWords(signIn: Pick<ProviderLoginSignIn, "provider" | "slot" | "account">): string | null {
  const email = signIn.account?.email?.trim();
  if (email) return email;
  const id = signIn.account?.id?.trim();
  if (!id) return null;
  if (signIn.provider === "copilot" && signIn.slot === "gh") return `${id} (GitHub CLI)`;
  // Codex's id is a workspace id, not something a person knows.
  return signIn.provider === "codex" ? null : id;
}

function signInsOf(status: ProviderLoginStatus | null, provider: ProviderLoginProvider): ProviderLoginSignIn[] {
  if (!status) return [];
  return status.signIns.filter((signIn) =>
    signIn.provider === provider
    && !isClaudePassKey(signIn.key)
    && !(provider === "pi" && signIn.slot === "anthropic"));
}

function unique(values: Array<string | null | undefined>): string[] {
  return [...new Set(values.filter((value): value is string => Boolean(value)))];
}

const OWN_STATES = new Set(["captured", "written_back", "other_owner_newer"]);
const OWN_KEPT_HERE: Record<string, string> = {
  account_refused: "Kept on this computer: your account didn't take it",
  too_large: "Too large to copy to your account",
  removed_from_account: "Not in your account: you removed it",
  unreadable: `${BRAND.NAME} couldn't read it`,
  account_unreadable: `${BRAND.NAME} can't read its copy in your account`,
};

/** "Offline, last seen 2 days ago", or "Offline" when the account never said. */
function offlineWords(computer: SignInComputer, now: number): string {
  return computer.lastSeenAt != null ? `Offline, last seen ${agoText(computer.lastSeenAt, now)}` : "Offline";
}

/** What the account knows about a computer that can't be asked: the sign-ins it saved there. */
function knownWithout(
  provider: ProviderLoginProvider,
  computer: SignInComputer,
  read: ComputerRead,
  account: ProviderLoginStatus | null,
  now: number,
): ComputerRow {
  const how = read.state === "offline"
    ? offlineWords(computer, now)
    : read.state === "loading"
      ? "Checking…"
      : read.state === "unreachable"
        ? "Can't be reached from here"
        : "Didn't answer";
  if (read.state === "loading") return { computer, accounts: [], how, note: null, tone: "unknown", keys: [] };
  // Claude's sign-in never leaves its computer, so the account knows nothing of it.
  const saved = provider === "claude" || !computer.machineKey
    ? []
    : signInsOf(account, provider).filter((signIn) => signIn.origin.machineKey === computer.machineKey);
  return {
    computer,
    accounts: unique(saved.map(accountWords)),
    how,
    note: saved.length ? "Its own sign-in, as it was when it was last online" : null,
    tone: "unknown",
    keys: saved.map((signIn) => signIn.key),
  };
}

function cloudRow(provider: ProviderLoginProvider, computer: SignInComputer, account: ProviderLoginStatus | null, names: Names): ComputerRow {
  const row = (fields: Omit<ComputerRow, "computer">): ComputerRow => ({ computer, ...fields });
  if (!account) return row({ accounts: [], how: "Checking your account…", note: null, tone: "unknown", keys: [] });
  if (!account.cloud.enabled) return row({ accounts: [], how: `Sign-ins are off for ${BRAND.CLOUD_NAME}`, note: null, tone: "off", keys: [] });
  if (provider === "claude") {
    const passes = (account.claudePasses ?? []).filter((pass) => !pass.unreadable && pass.on && pass.state !== "ended");
    if (!passes.length) return row({ accounts: [], how: "No Claude pass", note: "Claude's own sign-in is never copied", tone: "none", keys: [] });
    const made = unique(passes.map((pass) => (pass.unreadable ? null : pass.madeOnLabel)));
    return row({
      accounts: unique(passes.map((pass) => (pass.unreadable ? null : pass.email ?? pass.label))),
      how: made.length === 1 ? `Claude pass, approved on ${inSentence(made[0]!)}` : "Claude pass",
      note: null,
      tone: "from",
      keys: passes.map((pass) => pass.key),
    });
  }
  if (provider === "muse") {
    return account.cloud.inUse.muse === "key"
      ? row({ accounts: ["Saved key"], how: "From your account", note: null, tone: "from", keys: ["key"] })
      : row({ accounts: [], how: "Not copied", note: "Sign in on the cloud computer, or add a key", tone: "unknown", keys: [] });
  }
  const savedKey = Object.entries(account.cloud.inUse).some(([place, key]) =>
    key === "key" && (place === provider || place.startsWith(`${provider}:`)));
  const inUse = signInsOf(account, provider).filter((signIn) => signIn.inUseOnCloud);
  if (!inUse.length && !savedKey) return row({ accounts: [], how: "Not signed in", note: null, tone: "none", keys: [] });
  const origins = unique(inUse.map(names));
  return row({
    accounts: unique([...(savedKey ? ["Saved key"] : []), ...inUse.map((signIn) => accountWords(signIn) ?? `Sign-in from ${names(signIn)}`)]),
    how: origins.length === 1 && !savedKey ? `From your account, made on ${inSentence(origins[0]!)}` : "From your account",
    note: null,
    tone: "from",
    keys: [...inUse.map((signIn) => signIn.key), ...(savedKey ? ["key"] : [])],
  });
}

function claudeRow(computer: SignInComputer, instances: ProviderInstance[] | null): ComputerRow {
  if (!instances) return { computer, accounts: [], how: "Couldn't check", note: null, tone: "unknown", keys: [] };
  const held = instances.filter((instance) => instance.signedIn || instance.loginBroken === true);
  if (!held.length) return { computer, accounts: [], how: "Not signed in", note: null, tone: "none", keys: [] };
  const emails = unique(held.map((instance) => instance.account?.email?.trim() || null));
  const broken = held.some((instance) => instance.loginBroken === true && !instance.signedIn);
  return {
    computer,
    accounts: emails.length ? emails : ["Signed in, no email"],
    how: "Signed in here",
    note: broken ? "One account needs a new sign-in" : null,
    tone: "own",
    keys: emails.map((email) => `claude:${email.toLowerCase()}`),
  };
}

function askedRow(
  provider: ProviderLoginProvider,
  computer: SignInComputer,
  status: ProviderLoginStatus,
  account: ProviderLoginStatus | null,
  names: Names,
): ComputerRow {
  const row = status.providers.find((entry) => entry.provider === provider) ?? null;
  const base = { computer, accounts: [] as string[], note: null as string | null, keys: [] as string[] };
  if (!row) return { ...base, how: `Its ${BRAND.NAME} doesn't report this yet`, tone: "unknown" };
  const local = row.local;
  const find = (key: string | null) => (key
    ? status.signIns.find((signIn) => signIn.key === key) ?? account?.signIns.find((signIn) => signIn.key === key) ?? null
    : null);
  // Copilot: what DAEX can see is this computer's GitHub CLI login; Copilot's own `copilot login` is not read.
  if (provider === "copilot" && !OWN_STATES.has(local.state)) {
    const gh = row.ghCli ?? null;
    if (gh?.present) {
      return {
        ...base,
        accounts: gh.user ? [`${gh.user} (GitHub CLI)`] : ["GitHub CLI login"],
        how: "Signed in here",
        note: gh.allowed ? null : "Not copied: it is copied only when you turn it on there",
        tone: "own",
      };
    }
    return { ...base, how: gh ? "No GitHub CLI login" : "Not checked", note: gh ? "A sign-in made with copilot login isn't shown here" : null, tone: gh ? "none" : "unknown" };
  }
  if (OWN_STATES.has(local.state)) {
    const signIn = find(local.key);
    return {
      ...base,
      accounts: unique([signIn ? accountWords(signIn) : null]),
      how: "Signed in here",
      tone: "own",
      keys: local.key ? [local.key] : [],
    };
  }
  if (local.state in OWN_KEPT_HERE) {
    const signIn = find(local.key);
    return { ...base, accounts: unique([signIn ? accountWords(signIn) : null]), how: "Signed in here", note: OWN_KEPT_HERE[local.state] ?? null, tone: "own" };
  }
  if (local.state === "from_account") {
    const signIn = find(local.key);
    return {
      ...base,
      accounts: unique([signIn ? accountWords(signIn) : null]),
      how: signIn ? `From ${inSentence(names(signIn))}` : "From your account",
      tone: "from",
      keys: local.key ? [local.key] : [],
    };
  }
  if (local.state === "os_store") {
    return {
      ...base,
      how: "Signed in here",
      note: provider === "antigravity"
        ? "Kept in the OS keyring: copied only when you allow it there"
        : "Kept in the OS keychain, so it isn't copied",
      tone: "own",
    };
  }
  if (local.state === "not_signed_in") return { ...base, how: "Not signed in", tone: "none" };
  if (local.state === "settling") return { ...base, how: "Checking…", note: "It just changed", tone: "unknown" };
  if (local.state === "from_saved_key") return { ...base, accounts: ["Saved key"], how: "From your account", tone: "from", keys: ["key"] };
  // not_checked: not tracked, or this computer doesn't copy sign-ins now.
  if (row.carry !== "carried") return { ...base, how: "Not tracked", note: `${BRAND.NAME} doesn't copy Muse sign-ins`, tone: "unknown" };
  return { ...base, how: "Not checked", note: status.thisComputer.message, tone: "unknown" };
}

export function computerRow(
  provider: ProviderLoginProvider,
  computer: SignInComputer,
  read: ComputerRead,
  account: ProviderLoginStatus | null,
  names: Names,
  now: number,
): ComputerRow {
  if (computer.kind === "cloud") return cloudRow(provider, computer, account, names);
  if (read.state !== "ok") return knownWithout(provider, computer, read, account, now);
  if (provider === "claude") return claudeRow(computer, read.claude);
  return askedRow(provider, computer, read.status, account, names);
}

/** "Everywhere", "Everywhere but X", "Only X", "X, Y", "X, Y and 2 more", "Not in use". */
export function whereLabel(rows: readonly ComputerRow[], keys: readonly string[], extraNames: readonly string[] = []): WhereLabel {
  const wanted = new Set(keys);
  const on = rows.filter((row) => row.keys.some((key) => wanted.has(key)));
  const names = unique([...on.map((row) => row.computer.name), ...extraNames]);
  if (rows.length >= 2 && on.length === rows.length) return { text: "Everywhere", names, everywhere: true };
  const missing = rows.filter((row) => !on.includes(row));
  // One computer keeps its own, different sign-in; every other has this one.
  if (rows.length >= 3 && missing.length === 1 && missing[0]!.tone === "own") {
    return { text: `Everywhere but ${inSentence(missing[0]!.computer.name)}`, names, everywhere: false };
  }
  if (names.length === 0) return { text: "Not in use on a computer", names, everywhere: false };
  if (names.length === 1) return { text: `Only ${inSentence(names[0]!)}`, names, everywhere: false };
  if (names.length <= 3) return { text: names.join(", "), names, everywhere: false };
  return { text: `${names.slice(0, 2).join(", ")} and ${names.length - 2} more`, names, everywhere: false };
}

/** The account's sign-ins of one provider, one per account and place (the card rule, `signInCardBucket`). */
function accountSignInGroups(account: ProviderLoginStatus | null, provider: ProviderLoginProvider): ProviderLoginSignIn[][] {
  const groups = new Map<string, ProviderLoginSignIn[]>();
  for (const signIn of signInsOf(account, provider)) {
    const identity = accountIdentityOf(signIn.provider, signIn.account);
    const bucket = `${cloudChoiceKey(signIn.provider, signIn.slot)}\u0000${identity ?? `key:${signIn.key}`}`;
    groups.set(bucket, [...(groups.get(bucket) ?? []), signIn]);
  }
  return [...groups.values()];
}

function piGroupTitle(slot: string): string {
  return `Pi · ${slot === "xai" ? "xAI" : slot}`;
}

export function providerWhere({
  provider,
  computers,
  reads,
  account,
  names,
  now,
}: {
  provider: ProviderLoginProvider;
  computers: readonly SignInComputer[];
  reads: ReadonlyMap<string, ComputerRead>;
  account: ProviderLoginStatus | null;
  names: Names;
  now: number;
}): ProviderWhere {
  const rows = computers.map((computer) =>
    computerRow(provider, computer, reads.get(computer.id) ?? { state: "loading" }, account, names, now));
  const listedKeys = new Set(computers.map((computer) => computer.machineKey).filter(Boolean));
  const whereOf = (keys: readonly string[]): WhereLabel => {
    // A computer this window doesn't list still holds the sign-in it saved.
    const wanted = new Set(keys);
    const extra = signInsOf(account, provider)
      .filter((signIn) => wanted.has(signIn.key) && !(signIn.origin.machineKey && listedKeys.has(signIn.origin.machineKey)) && !signIn.origin.thisComputer)
      .map(names)
      .filter((name) => name !== BRAND.CLOUD_NAME);
    return whereLabel(rows, keys, extra);
  };

  let signIns: WhereSignIn[];
  if (provider === "claude") {
    // Claude: each computer's own accounts, by email, and DAEX Cloud's passes.
    const byEmail = new Map<string, string>();
    for (const row of rows) {
      if (row.computer.kind === "cloud") continue;
      for (const key of row.keys) {
        const email = key.slice("claude:".length);
        const shown = row.accounts.find((name) => name.toLowerCase() === email) ?? email;
        if (!byEmail.has(key)) byEmail.set(key, shown);
      }
    }
    signIns = [...byEmail.entries()].map(([key, title]) => ({
      id: key, title, group: null, sub: "Signed in on the computer itself, never copied", keys: [key], where: whereOf([key]),
    }));
    for (const pass of account?.claudePasses ?? []) {
      if (pass.unreadable || pass.state === "ended") continue;
      signIns.push({
        id: pass.key,
        title: "Claude pass",
        group: null,
        sub: [pass.email, pass.madeOnLabel ? `approved on ${inSentence(pass.madeOnLabel)}` : null].filter(Boolean).join(", ") || null,
        keys: [pass.key],
        where: whereOf([pass.key]),
      });
    }
  } else {
    signIns = accountSignInGroups(account, provider).map((copies) => {
      const lead = copies.find((signIn) => signIn.inUseOnCloud) ?? copies[0]!;
      const keys = copies.map((signIn) => signIn.key);
      const origins = unique(copies.map(names));
      return {
        id: lead.key,
        title: accountWords(lead) ?? `Sign-in from ${names(lead)}`,
        group: provider === "pi" ? piGroupTitle(lead.slot) : null,
        sub: `Signed in on ${origins.map(inSentence).join(", ")}`,
        keys,
        where: whereOf(keys),
      };
    });
  }
  return { provider, rows, signIns, whereOf };
}

/** True for a Claude pass key, so a page can tell passes from a computer's own accounts. */
export function isPassKey(key: string): boolean {
  return key.startsWith(CLAUDE_PASS_KEY_PREFIX);
}

/** A computer's name inside a sentence: "From this computer", not "From This computer". */
function inSentence(name: string): string {
  return name === "This computer" ? "this computer" : name;
}

/** The origin name of a sign-in: the account's name for that computer now, else what it was called at capture. */
export function originNames(machineNames: ReadonlyMap<string, string>): Names {
  return (signIn) => {
    const named = signIn.origin.machineKey ? machineNames.get(signIn.origin.machineKey) : undefined;
    return named ?? signInOriginName(signIn.origin);
  };
}
