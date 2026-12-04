import { normalizeGitRemoteIdentity } from "./crossMachineHandoff";
import type { SettingScope } from "./types/settingsScope";

/**
 * Turns ADE's four-value setting scope into the key the account store files a
 * row under.
 *
 * Only the two account scopes reach the store at all. A machine-scoped value
 * holds a path, a port, or a fact about hardware, so it is meaningless on
 * another computer and never leaves this one — that is the placement rule, and
 * this function is where it is enforced rather than merely described.
 *
 * Repo identity comes from `normalizeGitRemoteIdentity`, which is already the
 * host-agnostic normalizer the handoff and lane-matching paths share. ADE has
 * four remote normalizers with slightly different rules; adding a fifth for
 * settings would guarantee that two parts of the product eventually disagree
 * about whether two checkouts are the same repository.
 */

/** Every project, on this account. */
export const ACCOUNT_SCOPE_ALL = "all";

const REPO_SCOPE_PREFIX = "repo:";

const DEVICE_KEY_PREFIX = "device.";

/**
 * The account-store key for one computer's own copy of a setting, filed under
 * the account-wide scope (`ACCOUNT_SCOPE_ALL`).
 *
 * For preferences that differ per computer but that another process on that
 * computer must read (the brain reads the Apple remote-streaming cap and
 * recording overlays), so they cannot live only in the renderer's storage. The
 * device goes in the KEY rather than the scope: the relay accepts only `all`
 * and `repo:` scopes and keys of `[A-Za-z0-9._-]`. Null when the device id is
 * unknown or would not make a valid key.
 */
export function accountDeviceSettingKey(deviceId: string | null | undefined, key: string): string | null {
  const id = deviceId?.trim();
  if (!id || !/^[A-Za-z0-9_-]+$/.test(id)) return null;
  return `${DEVICE_KEY_PREFIX}${id}.${key}`;
}

/** The computer and the plain key inside a per-computer key; null for a key that names no computer. */
export function splitAccountDeviceSettingKey(key: string): { deviceId: string; key: string } | null {
  if (!key.startsWith(DEVICE_KEY_PREFIX)) return null;
  const rest = key.slice(DEVICE_KEY_PREFIX.length);
  const dot = rest.indexOf(".");
  if (dot <= 0 || dot === rest.length - 1) return null;
  return { deviceId: rest.slice(0, dot), key: rest.slice(dot + 1) };
}

/**
 * Strips anything credential-shaped before a host.
 *
 * `normalizeGitRemoteIdentity` preserves `user@` when the URL is malformed
 * enough to fall through to its last branch, and a remote of the form
 * `https://<token>@github.com/owner/repo` is a real thing people have in
 * `.git/config`. This key is sent to a Worker and stored in D1, so a token must
 * not be able to ride along inside it.
 */
function stripCredential(identity: string): string {
  return identity.replace(/^[^/@]+@/, "");
}

/**
 * The account-store key for one repository, or null when the project has no
 * usable remote.
 *
 * Null is a real answer, not a failure: a repository with no GitHub origin has
 * no identity that means anything on a second machine, so its repo-scoped
 * settings stay local until it gets one.
 *
 * Pass the canonical origin (`readGitOriginUrl` in main), so a checkout that
 * reaches GitHub through an SSH alias shares the key of every other checkout
 * of that repository. The `repo_scope_alias` account migration copies rows
 * from the alias key that ADE used before.
 */
export function accountRepoScopeKey(gitOriginUrl: string | null | undefined): string | null {
  const identity = normalizeGitRemoteIdentity(gitOriginUrl);
  if (!identity) return null;
  const cleaned = stripCredential(identity).replace(/\/+$/, "");
  // A bare host is not a repository. Requiring a path segment stops
  // `github.com` becoming one shared bucket for every remote ADE cannot parse.
  if (!cleaned.includes("/")) return null;
  return `${REPO_SCOPE_PREFIX}${cleaned}`;
}

/** `owner/name` → that GitHub repository's URL (no `.git`); null for anything else. */
export function githubSlugUrl(value: string): string | null {
  const trimmed = value.trim();
  return /^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9._-]+$/.test(trimmed)
    ? `https://github.com/${trimmed.replace(/\.git$/, "")}`
    : null;
}

/** A remote's address as typed: an http(s) or ssh URL, or `git@host:path`. */
export function isGitRemoteAddress(value: string): boolean {
  return /^(?:https?:\/\/|ssh:\/\/|git@)/i.test(value.trim());
}

/**
 * The key a setting saves under, or null when it does not belong in the account
 * store at all.
 *
 * Two different nulls, deliberately collapsed into one: a machine-scoped
 * setting never syncs, and a repo-scoped setting with no remote cannot yet. The
 * caller's behaviour is identical in both cases — keep it local — so making
 * them one answer removes a branch nobody would get right twice.
 */
export function accountSettingScopeKey(
  scope: SettingScope,
  gitOriginUrl: string | null | undefined,
): string | null {
  if (scope === "account") return ACCOUNT_SCOPE_ALL;
  if (scope === "account-repo") return accountRepoScopeKey(gitOriginUrl);
  return null;
}

/** True when this scope is the account's to carry between machines. */
export function isAccountScope(scope: SettingScope): boolean {
  return scope === "account" || scope === "account-repo";
}

/** True when this scope is filed under one repository rather than globally. */
export function isRepoScope(scope: SettingScope): boolean {
  return scope === "account-repo" || scope === "machine-repo";
}
