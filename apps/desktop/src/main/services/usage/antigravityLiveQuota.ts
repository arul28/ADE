/**
 * Live quota for Antigravity (ADE-302).
 *
 * agy's own `/usage` command, run headless from DAEX's pinned copy:
 * `agy -p /usage --output-format json`. agy reads its quota with its own
 * login, so DAEX never reads the token (the Keychain item stays agy's). The
 * run sends no prompt, opens no conversation (`conversation_id` is empty) and
 * spends no quota; it takes about 2 s (agy 1.5.19 and 1.5.20, Windows). With a
 * Gemini API key there is no account quota: `/usage` exits 2 (1.5.11+).
 *
 * The result (1.5.19, 1.5.20):
 *
 *   { "command": { "name": "usage", "data": { "groups": [
 *     { "name": "Gemini Models", "buckets": [
 *       { "id": "gemini-weekly", "window": "weekly",
 *         "remaining_fraction": 0.67, "reset_time": "2026-12-05T09:33:50Z" } ] },
 *     { "name": "Claude and GPT models", "buckets": [
 *       { "window": "weekly", "remaining_fraction": 1, "reset_time": "1970-01-01T00:00:00Z" },
 *       { "window": "5h", "remaining_fraction": 1, "reset_time": "1970-01-01T00:00:00Z" } ] } ] } } }
 *
 * Models in one group share its limits. A bucket nobody has used yet reads
 * `remaining_fraction` 1 with the epoch as its reset.
 *
 * Each read also runs `agy -p /credits --output-format json` right after, for
 * the account's AI credits (1.5.20; no conversation, no turns, no quota):
 *
 *   { "command": { "name": "credits", "data": {
 *     "remaining_credits": 0, "upgrade_uri": "https://antigravity.google/g1-upgrade" } } }
 *
 * A balance above 0 shows as a line on the provider's usage panel; a failed
 * credits read keeps the quota reading.
 *
 * A read starts agy, so the usage tracker's poll (every 1-5 min) only
 * publishes the last reading. A new read runs when there is none yet, when a
 * person asks (Refresh), after an Antigravity chat turn ended here, when a
 * shown window's reset has passed, and otherwise at most once an hour (the
 * quota is the account's, so use on another computer moves it too).
 */
import os from "node:os";
import type { UsageProviderMessage, UsageWindow, UsageWindowType } from "../../../shared/types";
import { providerSelfUpdateEnv } from "../../../shared/pinnedToolSpawnEnv";
import { resolveAcpExecutable } from "../ai/acpExecutables";
import { antigravityCredentialEnv, inspectAntigravityCredentials, readAntigravitySettings } from "../ai/antigravityAuth";
import { runReapedCommand } from "../shared/runReapedCommand";
import { antigravityTurnsEnded } from "../chat/acpHost/acpDialects/antigravityTurnOutcome";
import { isRecord } from "../shared/utils";
import { localUsageAccountId } from "./usageAccountId";
import type { UsageProviderPollContext, UsageProviderPollResult } from "./usageProviderStrategies";

const WEEK_MS = 7 * 24 * 60 * 60_000;
const FIVE_HOURS_MS = 5 * 60 * 60_000;
const READ_TIMEOUT_MS = 30_000;
/** With nothing new here, the reading is read again after this. */
const IDLE_MAX_AGE_MS = 60 * 60_000;
/** The least time between two reads that a turn or a passed reset starts. */
const ACTIVE_MIN_AGE_MS = 2 * 60_000;
/** A person's Refresh reads again unless the reading is this new. */
const USER_MIN_AGE_MS = 15_000;
/** After a failed read, automatic reads wait this long. */
const FAILURE_BACKOFF_MS = 15 * 60_000;
/** Between reads, the sign-in is checked this often (a person's Refresh checks at once). */
const SIGN_IN_RECHECK_MS = 5 * 60_000;

export type AntigravityUsageBucket = {
  window: string;
  /** 0..1, what is left. */
  remainingFraction: number;
  /** Null when agy names no reset (an unused bucket: the epoch). */
  resetsAtMs: number | null;
};

export type AntigravityUsageGroup = { name: string; buckets: AntigravityUsageBucket[] };

/** The groups in one `/usage --output-format json` result; null when it is not one. */
export function parseAntigravityUsage(stdout: string): AntigravityUsageGroup[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout.trim());
  } catch {
    return null;
  }
  const command = isRecord(parsed) && isRecord(parsed.command) ? parsed.command : null;
  const data = command && isRecord(command.data) ? command.data : null;
  if (!data || !Array.isArray(data.groups)) return null;
  const groups: AntigravityUsageGroup[] = [];
  for (const rawGroup of data.groups.slice(0, 16)) {
    if (!isRecord(rawGroup) || !Array.isArray(rawGroup.buckets)) continue;
    const name = typeof rawGroup.name === "string" && rawGroup.name.trim() ? rawGroup.name.trim().slice(0, 80) : "Models";
    const buckets: AntigravityUsageBucket[] = [];
    for (const rawBucket of rawGroup.buckets.slice(0, 16)) {
      if (!isRecord(rawBucket) || typeof rawBucket.window !== "string") continue;
      const remaining = rawBucket.remaining_fraction;
      if (typeof remaining !== "number" || !Number.isFinite(remaining)) continue;
      const reset = typeof rawBucket.reset_time === "string" ? Date.parse(rawBucket.reset_time) : Number.NaN;
      buckets.push({
        window: rawBucket.window,
        remainingFraction: Math.max(0, Math.min(1, remaining)),
        // The epoch (or anything before 2000) is agy's "no reset yet".
        resetsAtMs: Number.isFinite(reset) && reset > Date.UTC(2000, 0, 1) ? reset : null,
      });
    }
    if (buckets.length) groups.push({ name, buckets });
  }
  return groups.length ? groups : null;
}

/** `remaining_credits` from one `/credits --output-format json` result; null when it is not one. */
export function parseAntigravityCredits(stdout: string): number | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout.trim());
  } catch {
    return null;
  }
  const command = isRecord(parsed) && isRecord(parsed.command) ? parsed.command : null;
  if (!command || command.name !== "credits" || !isRecord(command.data)) return null;
  const remaining = command.data.remaining_credits;
  return typeof remaining === "number" && Number.isFinite(remaining) && remaining >= 0 ? remaining : null;
}

/** The usage panel's line for a credit balance; none at 0 (most accounts never buy credits). */
export function antigravityCreditsMessages(credits: number | null): UsageProviderMessage[] {
  if (credits == null || credits <= 0) return [];
  return [{
    provider: "antigravity",
    id: "antigravity-ai-credits",
    kind: "headline",
    message: `${Math.floor(credits).toLocaleString("en-US")} AI credits left`,
  }];
}

const WINDOW_TYPES: ReadonlyArray<{ window: string; type: UsageWindowType; durationMs: number }> = [
  { window: "weekly", type: "weekly", durationMs: WEEK_MS },
  { window: "5h", type: "five_hour", durationMs: FIVE_HOURS_MS },
];

/**
 * One window per kind (weekly, 5 h): the group closest to its limit, since a
 * chat on that group's models stops first. With several groups, each one's
 * use is in `modelBreakdown` under agy's group name. An unused bucket counts
 * as 0% with a reset one window from now (agy starts the window on first use).
 */
export function antigravityUsageToWindows(groups: readonly AntigravityUsageGroup[], readAtMs: number, nowMs: number): UsageWindow[] {
  const accountId = localUsageAccountId("antigravity");
  const out: UsageWindow[] = [];
  for (const { window, type, durationMs } of WINDOW_TYPES) {
    const rows = groups.flatMap((group) => group.buckets
      .filter((bucket) => bucket.window === window)
      // A reset that has passed: the bucket is full again, but agy has not said so yet.
      .map((bucket) => ({
        group: group.name,
        percentUsed: bucket.resetsAtMs !== null && bucket.resetsAtMs <= nowMs ? 0 : Math.round((1 - bucket.remainingFraction) * 1000) / 10,
        resetsAtMs: bucket.resetsAtMs !== null && bucket.resetsAtMs > nowMs ? bucket.resetsAtMs : nowMs + durationMs,
      })));
    if (!rows.length) continue;
    const top = rows.reduce((best, row) => (row.percentUsed > best.percentUsed ? row : best));
    const breakdown = rows.length > 1 ? Object.fromEntries(rows.map((row) => [row.group, row.percentUsed])) : null;
    out.push({
      provider: "antigravity",
      windowType: type,
      accountId,
      percentUsed: top.percentUsed,
      resetsAt: new Date(top.resetsAtMs).toISOString(),
      resetsInMs: Math.max(0, top.resetsAtMs - nowMs),
      windowDurationMs: durationMs,
      readAt: new Date(readAtMs).toISOString(),
      ...(breakdown ? { modelBreakdown: breakdown } : {}),
    });
  }
  return out;
}

type Reading = { groups: AntigravityUsageGroup[]; credits: number | null; readAtMs: number };

async function signedInWithAccount(): Promise<boolean> {
  const state = await inspectAntigravityCredentials();
  // A key method has no account quota (`/usage` exits 2).
  return state.authenticated && state.method !== "gemini-api-key" && state.method !== "agent-platform";
}

function pinnedBinaryPath(): string | null {
  const resolved = resolveAcpExecutable("antigravity");
  // A quota read never downloads the agent.
  return resolved.source === "fallback-command" || !resolved.path ? null : resolved.path;
}

/** One headless slash command (`/usage`, `/credits`); its stdout, or null when agy failed. */
async function runSlashCommand(binaryPath: string, command: string): Promise<string | null> {
  const env: NodeJS.ProcessEnv = {
    // Only the recorded method's Google variables, as for a chat.
    ...antigravityCredentialEnv(process.env, readAntigravitySettings(process.env).method),
    ...providerSelfUpdateEnv("antigravity"),
  };
  const result = await runReapedCommand(binaryPath, ["-p", command, "--output-format", "json"], {
    cwd: os.tmpdir(),
    env,
    timeoutMs: READ_TIMEOUT_MS,
    maxBuffer: 256 * 1024,
  });
  return result.exitCode === 0 ? result.stdout : null;
}

async function readUsage(binaryPath: string): Promise<AntigravityUsageGroup[] | null> {
  const stdout = await runSlashCommand(binaryPath, "/usage");
  return stdout == null ? null : parseAntigravityUsage(stdout);
}

async function readCredits(binaryPath: string): Promise<number | null> {
  const stdout = await runSlashCommand(binaryPath, "/credits").catch(() => null);
  return stdout == null ? null : parseAntigravityCredits(stdout);
}

/** The usage tracker's `antigravity` strategy: the last reading, read again only when it is due. */
export function createAntigravityQuotaReader(): {
  poll(context: UsageProviderPollContext): Promise<UsageProviderPollResult>;
} {
  let latest: Reading | null = null;
  let seenActivity = antigravityTurnsEnded();
  let failedAtMs = 0;
  let inFlight: Promise<void> | null = null;

  const due = (reason: UsageProviderPollContext["reason"], now: number): boolean => {
    if (!latest) return reason === "user" || now - failedAtMs >= FAILURE_BACKOFF_MS;
    const age = now - latest.readAtMs;
    if (reason === "user") return age >= USER_MIN_AGE_MS;
    if (now - failedAtMs < FAILURE_BACKOFF_MS) return false;
    if (age >= IDLE_MAX_AGE_MS) return true;
    if (age < ACTIVE_MIN_AGE_MS) return false;
    // An Antigravity chat turn ended here since the last reading.
    if (antigravityTurnsEnded() !== seenActivity) return true;
    return latest.groups.some((group) => group.buckets.some((bucket) => bucket.resetsAtMs !== null && bucket.resetsAtMs <= now));
  };

  const read = async (binaryPath: string): Promise<void> => {
    const activityAtStart = antigravityTurnsEnded();
    const groups = await readUsage(binaryPath).catch(() => null);
    if (!groups) {
      failedAtMs = Date.now();
      return;
    }
    // Same cadence as the quota: read only alongside it, never on its own.
    const credits = await readCredits(binaryPath);
    latest = { groups, credits: credits ?? latest?.credits ?? null, readAtMs: Date.now() };
    seenActivity = activityAtStart;
    failedAtMs = 0;
  };

  let signedIn = false;
  let signInCheckedAtMs = 0;

  return {
    async poll(context) {
      const now = Date.now();
      // The sign-in check can start the OS keyring's list command, so it runs
      // only before a read and otherwise every few minutes (a sign-out clears
      // the reading), never on every poll.
      const wantRead = !inFlight && due(context.reason, now);
      const recheck = context.reason === "user"
        || now - signInCheckedAtMs >= SIGN_IN_RECHECK_MS
        || (wantRead && signedIn);
      if (recheck) {
        signInCheckedAtMs = now;
        signedIn = await signedInWithAccount().catch(() => false);
      }
      if (!signedIn) {
        latest = null;
        return { disposition: "not_signed_in", windows: [], errors: [] };
      }
      const binaryPath = wantRead ? pinnedBinaryPath() : null;
      // Not downloaded yet: wait as after a failure rather than look again every poll.
      if (wantRead && !binaryPath) failedAtMs = now;
      if (binaryPath && !inFlight) {
        inFlight = read(binaryPath).finally(() => {
          inFlight = null;
        });
      }
      // The first reading and a person's Refresh wait for agy; later ones show the last reading meanwhile.
      if (inFlight && (!latest || context.reason === "user")) await inFlight;
      const reading = latest as Reading | null;
      if (!reading) return { disposition: "preserve_previous", windows: [], errors: [] };
      const windows = antigravityUsageToWindows(reading.groups, reading.readAtMs, Date.now());
      const providerMessages = antigravityCreditsMessages(reading.credits);
      return {
        windows,
        freshWindowCount: windows.length,
        source: "cli",
        errors: [],
        ...(providerMessages.length ? { providerMessages } : {}),
      };
    },
  };
}
