/**
 * Claude banked resets — Claude Code's `cedar_ember` program.
 *
 * Claude Code hands out reset credits the way Codex does: the CLI reads the
 * grants from its OAuth usage endpoint and claims one against the account's
 * organization. ADE mirrors that read and claim with an OAuth token the caller
 * already holds — the quota poll's cached login, which on macOS came from the
 * Keychain read the poll was allowed to make — or, off macOS, the token the CLI
 * keeps on disk. This module never opens the Keychain itself: an unattended
 * Keychain lookup per read is exactly the prompt storm the credential hygiene
 * in `providerCredentialSources.ts` exists to prevent. On macOS without a
 * caller-supplied token it returns "unavailable" without sending anything.
 *
 * Every failure reads as "no resets" so the live usage bars never break on this
 * optional extra; a claim that did not happen is never reported as one.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  UsageResetCreditBlock,
  UsageResetCreditGroup,
  UsageResetCreditKind,
  UsageResetCreditResult,
  UsageResetCredits,
} from "../../../shared/types";
import { getErrorMessage, isRecord, safeJsonParse } from "../shared/utils";
import { RESET_KIND_ORDER } from "../../../shared/usageResetCredit";

const CLAUDE_API_BASE = "https://api.anthropic.com";
const CLAUDE_USAGE_PATH = "/api/oauth/usage";
const CLAUDE_OAUTH_BETA = "oauth-2025-04-20";
const CLAUDE_RESET_PROGRAM = "cedar_ember";
const CLAUDE_RESET_READ_TIMEOUT_MS = 10_000;
const CLAUDE_RESET_CONSUME_TIMEOUT_MS = 25_000;
/**
 * Last-resort `user-agent` version. The CLI sends `claude-cli/<version>`; ADE
 * resolves the installed version from the native install's version directory
 * and falls back to this when it cannot, rather than inventing a per-request
 * value. The read endpoint accepts the request without a versioned agent, so a
 * wrong guess costs nothing.
 */
const CLAUDE_CLI_FALLBACK_VERSION = "2.1.0";

const GRANT_ID_PATTERN = /^[a-z0-9_-]{1,40}$/;
const REQUEST_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const COMPLETE_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

/**
 * Banked Claude resets, shaped to the generic `UsageAccount.resetCredits`
 * contract plus the per-kind grant ids each claim needs.
 *
 * `creditIdsByKind` and `nextCreditId` never leave the main process — they are
 * redemption handles carried here rather than re-derived from a re-read at
 * claim time. Each spendable kind carries its own grant id so a person can
 * choose any usable kind and claim that kind's grant (matching Claude Code's
 * own selection rule).
 */
export type ClaudeResetCredits = UsageResetCredits & {
  creditIdsByKind?: Partial<Record<UsageResetCreditKind, string>>;
  nextCreditId?: string;
};

/** The outcome of one claim, plus whether a retry must reuse the same request id. */
export type ClaudeResetConsumeAttempt = {
  result: UsageResetCreditResult;
  /**
   * True when nothing confirmed the claim (a transport failure, a 5xx, or the
   * server's `unavailable`): the same claim must be sent again so a retry asks
   * about the original request instead of minting a second one.
   */
  retrySameClaim: boolean;
};

/**
 * Whether this platform keeps the Claude OAuth token in the on-disk credentials
 * file this module may read on its own.
 *
 * macOS keeps it in the Keychain, which this module never opens, so there a
 * read or claim needs the caller's token (the quota poll's cached login). The
 * file read is gated before it happens, not after.
 */
function claudeTokenFileReadable(
  platform: NodeJS.Platform = process.platform,
): boolean {
  return platform !== "darwin";
}

/**
 * The result of reading one account's banked resets.
 *
 * `ok` is a confirmed answer — `credits` null means the account has none.
 * `unavailable` is "we could not find out" (macOS, no readable login, a failed
 * request); it must not be read as a confirmed zero, so a caller can keep the
 * last known reading instead of blanking a live control on a transient outage.
 */
export type ClaudeResetCreditsRead =
  | { status: "ok"; credits: ClaudeResetCredits | null }
  | { status: "unavailable" };

/** Rejects unparseable and calendar-invalid timestamps such as February 30. */
function isFutureTimestamp(value: string, nowMs: number): boolean {
  if (!COMPLETE_TIMESTAMP.test(value)) return false;
  const [year, month, day] = value.slice(0, 10).split("-").map(Number);
  if (!Number.isFinite(year) || !Number.isFinite(month) || !Number.isFinite(day)) return false;
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed) || parsed <= nowMs) return false;
  return Date.UTC(year, month - 1, day) <= Date.UTC(year, month, 0);
}

type ClaudeResetGrant = {
  id: string;
  resetsLeft: number;
  endsAt: string | null;
  paused: boolean;
  usableNow: boolean;
  useRequiresLimit: boolean;
  clears: string[];
  blocking: string[];
  percentUsed: Record<string, number>;
  type: "session" | "weekly" | "full" | null;
  givesBackWeekly: boolean;
  unavailableReason: string | null;
};

function stringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string").slice(0, 16)
    : [];
}

function percentMap(value: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (!isRecord(value)) return out;
  for (const [key, raw] of Object.entries(value)) {
    if (typeof raw === "number" && Number.isFinite(raw) && raw >= 0 && raw <= 100) out[key] = raw;
  }
  return out;
}

function parseGrant(value: unknown): ClaudeResetGrant | null {
  if (!isRecord(value)) return null;
  const id = typeof value.id === "string" ? value.id : null;
  if (!id || !GRANT_ID_PATTERN.test(id)) return null;
  const resetsLeft = typeof value.resets_left === "number" && Number.isInteger(value.resets_left)
    ? value.resets_left
    : null;
  if (resetsLeft == null || resetsLeft < 0) return null;
  const type = value.type === "session" || value.type === "weekly" || value.type === "full" ? value.type : null;
  return {
    id,
    resetsLeft,
    endsAt: typeof value.ends_at === "string" ? value.ends_at : null,
    paused: value.paused === true,
    usableNow: value.usable_now === true,
    // Claude Code reads a missing flag as "needs a limit", the safe side.
    useRequiresLimit: value.use_requires_limit !== false,
    clears: stringList(value.clears),
    blocking: stringList(value.blocking),
    percentUsed: percentMap(value.percent_used),
    type,
    givesBackWeekly: value.gives_back_weekly === true,
    unavailableReason: typeof value.unavailable_reason === "string" ? value.unavailable_reason : null,
  };
}

/**
 * The kind of a grant, by Claude Code's own rule: a grant that gives back the
 * weekly share is a Fable reset whatever its `type`; otherwise its `type`;
 * otherwise what it clears.
 */
function grantKind(grant: ClaudeResetGrant): UsageResetCreditKind {
  if (grant.givesBackWeekly) return "fable";
  if (grant.type) return grant.type;
  const session = grant.clears.includes("five_hour");
  const other = grant.clears.some((window) => window !== "five_hour");
  if (session && !other) return "session";
  if (other && !session) return "weekly";
  return "full";
}

/** Why a grant cannot be spent now, by Claude Code's own order of checks. */
function grantBlock(
  grant: ClaudeResetGrant,
  block: { atLimit: boolean; exhausted: string[]; cooldownUntil: string | null },
): UsageResetCreditBlock {
  if (grant.paused) return "paused";
  switch (grant.unavailableReason) {
    case "cooldown":
    case "blocked_five_hour":
    case "blocked_seven_day":
    case "blocked_other":
    case "cannot_clear":
    case "needs_limit":
      return grant.unavailableReason;
    case "blocked_opus":
    case "blocked_sonnet":
      return "blocked_model";
    case null:
      break;
    default:
      return "unavailable";
  }
  if (block.cooldownUntil) return "cooldown";
  for (const window of grant.blocking) {
    if (window === "five_hour") return "blocked_five_hour";
    if (window === "seven_day") return "blocked_seven_day";
    if (window === "seven_day_opus" || window === "seven_day_sonnet") return "blocked_model";
  }
  if (grant.blocking.length > 0) return "blocked_other";
  const refills = (window: string) =>
    grant.clears.includes(window) || (window === "seven_day" && grant.givesBackWeekly);
  if (block.atLimit && !block.exhausted.some(refills)) return "cannot_clear";
  return grant.useRequiresLimit ? "needs_limit" : "unavailable";
}

/**
 * Map the usage response's `cedar_ember` block to the reset-credit contract.
 *
 * Spent, expired and malformed grants are dropped. Every kind with a live,
 * unpaused `usable_now` grant is spendable and carries its own grant id in
 * `creditIdsByKind` (preferring `next_grant_id` within that kind, else the
 * first usable grant of that kind — matching Claude Code's own rule). `next`
 * stays set on one spendable group (the server's `next_grant_id` kind when
 * usable, else the first spendable kind) so older clients that still gate on
 * `next` keep working without spending the wrong kind.
 *
 * `givesBackPercent` is intentionally omitted: a Fable grant's `percent_used`
 * is its own scoped cap, not a share of the account's weekly limit, and
 * reporting it as a weekly share would lie to the person.
 */
export function parseClaudeResetCredits(block: unknown, nowMs: number): ClaudeResetCredits | null {
  if (!isRecord(block) || block.eligible !== true) return null;
  const rawGrants = Array.isArray(block.grants) ? block.grants : [];
  const banked = rawGrants
    .map(parseGrant)
    .filter((grant): grant is ClaudeResetGrant => grant != null)
    .filter((grant) => grant.resetsLeft > 0
      && (grant.endsAt == null || isFutureTimestamp(grant.endsAt, nowMs)));
  const usable = banked.filter((grant) => !grant.paused && grant.usableNow);
  const nextGrantId = typeof block.next_grant_id === "string" ? block.next_grant_id : null;
  const serverNext = nextGrantId ? usable.find((grant) => grant.id === nextGrantId) ?? null : null;
  const cooldownUntil = typeof block.cooldown_until === "string" && isFutureTimestamp(block.cooldown_until, nowMs)
    ? block.cooldown_until
    : null;
  const blockState = {
    atLimit: block.at_limit === true,
    exhausted: stringList(block.exhausted),
    cooldownUntil,
  };

  const byKind = new Map<UsageResetCreditKind, UsageResetCreditGroup>();
  // Resets of each kind that cannot be spent now: a kind with one spendable
  // grant is spendable, but its other grants still wait.
  const waitingByKind = new Map<UsageResetCreditKind, number>();
  const creditIdsByKind: Partial<Record<UsageResetCreditKind, string>> = {};
  for (const grant of banked) {
    const kind = grantKind(grant);
    const expiresAt = grant.endsAt ? new Date(grant.endsAt).toISOString() : undefined;
    const spendable = !grant.paused && grant.usableNow;
    const blocked = spendable ? undefined : grantBlock(grant, blockState);
    if (!spendable) {
      waitingByKind.set(kind, (waitingByKind.get(kind) ?? 0) + grant.resetsLeft);
    } else if (!creditIdsByKind[kind] || grant === serverNext) {
      creditIdsByKind[kind] = grant.id;
    }
    const group = byKind.get(kind);
    if (!group) {
      byKind.set(kind, {
        kind,
        count: grant.resetsLeft,
        ...(expiresAt ? { expiresAt } : {}),
        ...(blocked ? { blocked } : {}),
      });
      continue;
    }
    group.count += grant.resetsLeft;
    if (expiresAt && (!group.expiresAt || expiresAt < group.expiresAt)) group.expiresAt = expiresAt;
    // One spendable grant makes the kind spendable.
    if (spendable) delete group.blocked;
  }
  for (const group of byKind.values()) {
    const waiting = waitingByKind.get(group.kind) ?? 0;
    if (!group.blocked && waiting > 0) group.waiting = waiting;
  }
  const spendableGroups = [...byKind.values()]
    .filter((group) => !group.blocked)
    .sort((a, b) => RESET_KIND_ORDER.indexOf(a.kind) - RESET_KIND_ORDER.indexOf(b.kind));
  const nextKind = (serverNext ? grantKind(serverNext) : null) ?? spendableGroups[0]?.kind ?? null;
  if (nextKind) {
    const nextGroup = byKind.get(nextKind);
    if (nextGroup) nextGroup.next = true;
  }
  const groups = [...byKind.values()].sort((a, b) =>
    Number(b.next === true) - Number(a.next === true)
    || Number(!b.blocked) - Number(!a.blocked)
    || RESET_KIND_ORDER.indexOf(a.kind) - RESET_KIND_ORDER.indexOf(b.kind));

  const shared = groups.length > 0 ? { groups } : {};
  const availableCount = usable.reduce((sum, grant) => sum + grant.resetsLeft, 0);
  if (availableCount === 0 || !nextKind) return { availableCount: 0, ...shared };
  const nextCreditId = creditIdsByKind[nextKind];
  const nextExpiresAt = usable
    .map((grant) => (grant.endsAt ? new Date(grant.endsAt).toISOString() : null))
    .filter((iso): iso is string => iso !== null)
    .sort()[0];
  return {
    availableCount,
    ...(nextExpiresAt ? { nextExpiresAt } : {}),
    ...(nextCreditId ? { nextCreditId } : {}),
    creditIdsByKind,
    ...shared,
  };
}

export function claudeResetCreditsFromUsagePayload(
  payload: unknown,
  nowMs: number,
): ClaudeResetCredits | null {
  if (!isRecord(payload)) return null;
  return parseClaudeResetCredits(payload.cedar_ember, nowMs);
}

function claudeCredentialsFile(configHome: string | undefined): string {
  const scoped = configHome?.trim();
  return scoped
    ? path.join(path.resolve(scoped), ".credentials.json")
    : path.join(os.homedir(), ".claude", ".credentials.json");
}

/**
 * `.claude.json` sits beside the home directory for the default account, and
 * inside a `CLAUDE_CONFIG_DIR` for a scoped one. Both are tried for the default
 * because older installs wrote the home copy in one of two places.
 */
function claudeAccountConfigFiles(configHome: string | undefined): string[] {
  const scoped = configHome?.trim();
  return scoped
    ? [path.join(path.resolve(scoped), ".claude.json")]
    : [path.join(os.homedir(), ".claude.json"), path.join(os.homedir(), ".claude", ".claude.json")];
}

async function readJsonFile(file: string): Promise<unknown> {
  try {
    return safeJsonParse<unknown>(await fs.promises.readFile(file, "utf8"), null);
  } catch {
    return null;
  }
}

export async function readClaudeAccessToken(configHome?: string): Promise<string | null> {
  const parsed = await readJsonFile(claudeCredentialsFile(configHome));
  if (!isRecord(parsed) || !isRecord(parsed.claudeAiOauth)) return null;
  const token = typeof parsed.claudeAiOauth.accessToken === "string"
    ? parsed.claudeAiOauth.accessToken.trim()
    : "";
  return token || null;
}

export async function readClaudeOrganizationUuid(configHome?: string): Promise<string | null> {
  for (const file of claudeAccountConfigFiles(configHome)) {
    const parsed = await readJsonFile(file);
    if (!isRecord(parsed) || !isRecord(parsed.oauthAccount)) continue;
    const organization = typeof parsed.oauthAccount.organizationUuid === "string"
      ? parsed.oauthAccount.organizationUuid.trim()
      : "";
    if (organization) return organization;
  }
  return null;
}

let cachedClaudeCliVersion: string | null = null;

/** The installed Claude Code version, from the native install's version dir. */
async function resolveClaudeCliVersion(): Promise<string> {
  if (cachedClaudeCliVersion) return cachedClaudeCliVersion;
  try {
    const dir = path.join(os.homedir(), ".local", "share", "claude", "versions");
    const entries = await fs.promises.readdir(dir);
    const versions = entries
      .filter((entry) => /^\d+\.\d+\.\d+$/.test(entry))
      .sort((a, b) => {
        const [aMajor, aMinor, aPatch] = a.split(".").map(Number);
        const [bMajor, bMinor, bPatch] = b.split(".").map(Number);
        return aMajor - bMajor || aMinor - bMinor || aPatch - bPatch;
      });
    const latest = versions[versions.length - 1];
    if (latest) cachedClaudeCliVersion = latest;
  } catch {
    // No native install directory; the fallback agent is fine.
  }
  return cachedClaudeCliVersion ?? CLAUDE_CLI_FALLBACK_VERSION;
}

function claudeHeaders(token: string, version: string, withBody: boolean): Record<string, string> {
  return {
    authorization: `Bearer ${token}`,
    "anthropic-beta": CLAUDE_OAUTH_BETA,
    "user-agent": `claude-cli/${version} (external, cli)`,
    ...(withBody ? { "content-type": "application/json" } : {}),
  };
}

/**
 * Read one account's banked resets.
 *
 * Any failure — no token (macOS without the caller's), a non-2xx response, a thrown request —
 * is `unavailable`, never a confirmed zero, so the caller keeps the last known
 * reading rather than hiding a live control on a transient outage. `accessToken`
 * lets the caller reuse the credential path's cached (and possibly refreshed)
 * login instead of the file's possibly-stale token; the file is the fallback.
 */
export async function readClaudeResetCredits(args: {
  configHome?: string;
  accessToken?: string;
  nowMs?: number;
  platform?: NodeJS.Platform;
  cliVersion?: string;
  fetchImpl?: typeof fetch;
} = {}): Promise<ClaudeResetCreditsRead> {
  const token = args.accessToken?.trim()
    || (claudeTokenFileReadable(args.platform) ? await readClaudeAccessToken(args.configHome) : null);
  if (!token) return { status: "unavailable" };
  const version = args.cliVersion ?? await resolveClaudeCliVersion();
  const fetchImpl = args.fetchImpl ?? fetch;
  try {
    const response = await fetchImpl(
      `${CLAUDE_API_BASE}${CLAUDE_USAGE_PATH}?cedar_ember=1&skip_spend=1`,
      {
        method: "GET",
        headers: claudeHeaders(token, version, false),
        signal: AbortSignal.timeout(CLAUDE_RESET_READ_TIMEOUT_MS),
      },
    );
    if (!response.ok) return { status: "unavailable" };
    const payload = safeJsonParse<unknown>(await response.text(), null);
    return {
      status: "ok",
      credits: claudeResetCreditsFromUsagePayload(payload, args.nowMs ?? Date.now()),
    };
  } catch {
    return { status: "unavailable" };
  }
}

/**
 * Claim `grantId` for the account's organization.
 *
 * The ids are checked before anything is sent, so a malformed credit never
 * becomes a request. Claude's own result vocabulary is mapped onto the shared
 * outcome statuses; `cooldown`, `429`, and a signed-out answer are settled (a
 * retry is a fresh claim), while an unanswered or unconfirmed claim keeps its
 * request id.
 */
export async function consumeClaudeResetCredit(args: {
  configHome?: string;
  accessToken?: string;
  grantId: string;
  requestId: string;
  platform?: NodeJS.Platform;
  cliVersion?: string;
  fetchImpl?: typeof fetch;
}): Promise<ClaudeResetConsumeAttempt> {
  const failure = (message: string, retrySameClaim = false): ClaudeResetConsumeAttempt => ({
    result: { ok: false, status: "failure", message },
    retrySameClaim,
  });
  if (!args.accessToken?.trim() && !claudeTokenFileReadable(args.platform)) {
    return failure("Sign in to Claude again to redeem resets.");
  }
  if (!GRANT_ID_PATTERN.test(args.grantId) || !REQUEST_ID_PATTERN.test(args.requestId)) {
    return failure("Claude returned a malformed reset credit.");
  }
  const [fileToken, organization] = await Promise.all([
    args.accessToken?.trim() ? Promise.resolve(null) : readClaudeAccessToken(args.configHome),
    readClaudeOrganizationUuid(args.configHome),
  ]);
  const token = args.accessToken?.trim() || fileToken;
  if (!token || !organization) return failure("Sign in to Claude again to redeem resets.");

  const version = args.cliVersion ?? await resolveClaudeCliVersion();
  const fetchImpl = args.fetchImpl ?? fetch;
  let response: Awaited<ReturnType<typeof fetch>>;
  try {
    response = await fetchImpl(
      `${CLAUDE_API_BASE}/api/organizations/${encodeURIComponent(organization)}/reset_rate_limits`,
      {
        method: "POST",
        headers: claudeHeaders(token, version, true),
        body: JSON.stringify({
          program: CLAUDE_RESET_PROGRAM,
          grant_id: args.grantId,
          request_id: args.requestId,
        }),
        signal: AbortSignal.timeout(CLAUDE_RESET_CONSUME_TIMEOUT_MS),
      },
    );
  } catch (error) {
    return failure(`Could not reach Claude to spend the reset: ${getErrorMessage(error)}`, true);
  }

  if (response.status === 429) {
    return failure("Claude is rate limiting resets. Try again soon.");
  }
  if (response.status === 401 || response.status === 403) {
    return failure("Sign in to Claude again to redeem resets.");
  }
  if (!response.ok) {
    return failure("Claude could not redeem the reset.", true);
  }
  const body = safeJsonParse<unknown>(await response.text(), null);
  const result = isRecord(body) && typeof body.result === "string" ? body.result : null;
  switch (result) {
    case "reset":
      return { result: { ok: true, status: "reset" }, retrySameClaim: false };
    case "not_limited":
      return { result: { ok: false, status: "nothingToReset" }, retrySameClaim: false };
    case "already_used":
      return { result: { ok: false, status: "alreadyRedeemed" }, retrySameClaim: false };
    case "ineligible":
      return { result: { ok: false, status: "noCredit" }, retrySameClaim: false };
    case "cooldown":
      return failure("Claude resets are cooling down. Try again later.");
    case "unavailable":
      return failure(
        "Claude could not confirm the reset. If you are still limited in a moment, try again.",
        true,
      );
    default:
      return failure("Claude could not redeem the reset.", true);
  }
}
