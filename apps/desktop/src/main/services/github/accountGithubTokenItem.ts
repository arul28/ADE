/**
 * The ADE account vault items that hold a GitHub token: kind `integration`,
 * scope `all`, value `{ v: 1, token }` (or `{ v: 1, removed: true }` after
 * "Remove from my account"). One place for the keys and the value format, so
 * the writers and the readers (`githubPatAccountSync.ts`,
 * `adeCloud/cloudGitCredential.ts`) never retype them.
 */

export const ACCOUNT_GITHUB_VAULT_KIND = "integration";

/** A pasted GitHub token (PAT). Written by `githubPatAccountSync.ts`. */
export const GITHUB_PAT_VAULT_KEY = "github";

/**
 * A `gh` CLI login copied to the account. Written by `githubGhAccountSync.ts`
 * in the same `{ v: 1, token }` / `{ v: 1, removed: true }` format.
 */
export const GITHUB_CLI_VAULT_KEY = "github-cli";

/** The token in a `{ v: 1, token }` value, trimmed; null for anything else (`removed`, another format, unreadable JSON). */
export function decodeAccountGithubToken(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object" || parsed.v !== 1) return null;
    return typeof parsed.token === "string" && parsed.token.trim() ? parsed.token.trim() : null;
  } catch {
    return null;
  }
}

const OFF_HERE_MAX_ACCOUNTS = 32;

/** True when running on a DAEX Cloud computer (which always adopts account GitHub sign-ins). */
export function isCloudComputerRuntime(): boolean {
  return Boolean((process.env.DAEX_CLOUD_INSTANCE_ID || process.env.ADE_CLOUD_INSTANCE_ID)?.trim());
}

/** Parses the per-computer opted-out account user-ID list stored in the machine credential store. */
export function decodeOffHereUserIds(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const out: string[] = [];
    for (const entry of parsed) {
      if (typeof entry === "string" && entry.trim() && !out.includes(entry.trim())) {
        out.push(entry.trim());
      }
    }
    return out.slice(-OFF_HERE_MAX_ACCOUNTS);
  } catch {
    return [];
  }
}

/** Returns the updated serialized list (or `null` when empty and the key should be deleted). */
export function encodeUpdatedOffHereUserIds(
  raw: string | null | undefined,
  userId: string,
  off: boolean,
): string | null {
  const next = decodeOffHereUserIds(raw).filter((entry) => entry !== userId);
  if (off) next.push(userId);
  const trimmed = next.slice(-OFF_HERE_MAX_ACCOUNTS);
  return trimmed.length > 0 ? JSON.stringify(trimmed) : null;
}
