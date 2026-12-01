/**
 * Live quota for Antigravity (ADE-302), read only while a person looks.
 *
 * agy's own `/usage` command, run headless from DAEX's pinned copy:
 * `agy -p /usage --output-format json`. Google's Antigravity terms (section 6)
 * permit running the unmodified harness through its supported interfaces,
 * including the CLI in headless mode and from another harness. agy reads its
 * quota with its own login, so DAEX never reads the token (the keyring item
 * stays agy's). The run sends no prompt, opens no conversation
 * (`conversation_id` is empty, `num_turns` 0, every token count 0) and spends
 * no quota; it takes about 2 s. With a Gemini API key there is no account
 * quota: `/usage` exits 2 (1.5.11+).
 *
 * The result (1.5.19, 1.5.20; checked again 2026-11-30):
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
 * the account's AI credits (no conversation, no turns, no quota):
 *
 *   { "command": { "name": "credits", "data": {
 *     "remaining_credits": 0, "upgrade_uri": "https://antigravity.google/g1-upgrade" } } }
 *
 * A balance above 0 shows as a line on the provider's usage panel; a failed
 * credits read keeps the quota reading.
 *
 * When it runs: a read starts agy twice, so it never runs on the usage
 * tracker's timer or at launch. It runs only when a usage surface that shows
 * Antigravity is on screen (the popover, the welcome band, Settings usage:
 * each notes demand, `onScreen` in the poll context) or a person presses
 * Refresh, and then only when the last reading is older than
 * {@link CACHE_MS} (a Refresh: {@link USER_MIN_AGE_MS}). A failed read waits
 * out the same cache. Every other poll keeps the snapshot's reading, and its
 * age, with no I/O. One read at a time; each `agy -p` run is killed with its
 * tree after {@link READ_TIMEOUT_MS}.
 *
 * Machine scope: the reader lives in the brain of the machine whose agy
 * sign-in it reads, like the Claude and Codex readers. A surface notes demand
 * on the machine its tab is bound to, and a pinned Refresh goes to the pinned
 * machine; vendor plan usage is never stored on the account server.
 */
import os from "node:os";
import type { UsageProviderMessage, UsageWindow, UsageWindowType } from "../../../shared/types";
import { providerSelfUpdateEnv } from "../../../shared/pinnedToolSpawnEnv";
import { captureError } from "../../../shared/sentry/capture";
import { resolveAcpExecutable } from "../ai/acpExecutables";
import { antigravityCredentialEnv, inspectAntigravityCredentials, readAntigravitySettings } from "../ai/antigravityAuth";
import { runReapedCommand } from "../shared/runReapedCommand";
import { isRecord } from "../shared/utils";
import { localUsageAccountId } from "./usageAccountId";
import type { UsageProviderPollContext, UsageProviderPollResult } from "./usageProviderStrategies";

const WEEK_MS = 7 * 24 * 60 * 60_000;
const FIVE_HOURS_MS = 5 * 60 * 60_000;
/** Each `agy -p` run is killed (its whole tree on Windows) after this. */
const READ_TIMEOUT_MS = 20_000;
/** A reading (or a failed read) is kept this long before a surface on screen reads again. */
const CACHE_MS = 5 * 60_000;
/** A person's Refresh reads again unless the reading is this new. */
const USER_MIN_AGE_MS = 60_000;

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

type Reading = {
  groups: AntigravityUsageGroup[];
  credits: number | null;
  readAtMs: number;
  /** The sign-in this reading belongs to (`signInKey`); another sign-in drops it. */
  signInKey: string;
};

/**
 * Which of agy's sign-ins a reading belongs to: its recorded method, or null
 * when there is no account quota to read (a key method: `/usage` exits 2, or
 * no sign-in at all). agy keeps one Google login per machine and names no
 * email, so a reading is per machine and method; a sign-out drops it.
 */
async function accountSignInKey(): Promise<string | null> {
  const state = await inspectAntigravityCredentials();
  if (!state.authenticated || state.method === "gemini-api-key" || state.method === "agent-platform") return null;
  return state.method ?? "google";
}

function pinnedBinary(): { path: string; args: string[] } | null {
  const resolved = resolveAcpExecutable("antigravity");
  // A quota read never downloads the agent.
  if (resolved.source === "fallback-command" || !resolved.path) return null;
  return { path: resolved.path, args: resolved.args ?? [] };
}

/** One headless slash command (`/usage`, `/credits`); its stdout, or null when agy failed. */
async function runSlashCommand(binary: { path: string; args: string[] }, command: string): Promise<string | null> {
  const env: NodeJS.ProcessEnv = {
    // Only the recorded method's Google variables, as for a chat.
    ...antigravityCredentialEnv(process.env, readAntigravitySettings(process.env).method),
    ...providerSelfUpdateEnv("antigravity"),
  };
  // Killed with its whole tree on a timeout (taskkill on Windows, the process
  // group elsewhere), so a stuck agy never outlives the read.
  const result = await runReapedCommand(binary.path, [...binary.args, "-p", command, "--output-format", "json"], {
    cwd: os.tmpdir(),
    env,
    timeoutMs: READ_TIMEOUT_MS,
    maxBuffer: 256 * 1024,
  });
  return result.exitCode === 0 ? result.stdout : null;
}

export type AntigravityQuotaReader = {
  /** The usage tracker's `antigravity` strategy. */
  poll(context: UsageProviderPollContext): Promise<UsageProviderPollResult>;
  /**
   * Whether a surface that just came on screen should start a poll for this
   * reader: no read running, the last one is older than the cache, and the
   * last check did not find agy signed out. No I/O.
   */
  wantsRead(nowMs?: number): boolean;
};

export function createAntigravityQuotaReader(): AntigravityQuotaReader {
  let latest: Reading | null = null;
  /** The last read that failed (or found no agy), so a surface on screen waits out the cache before trying again. */
  let failedAtMs = 0;
  /** null until the first check; false when agy was last found signed out. */
  let signedIn: boolean | null = null;
  let inFlight: Promise<void> | null = null;
  /** The reading the tracker last received; later polls keep the snapshot's copy and its age. */
  let publishedReadAtMs = 0;

  const lastAttemptAtMs = (): number => Math.max(latest?.readAtMs ?? 0, failedAtMs);

  const due = (reason: UsageProviderPollContext["reason"], now: number): boolean => {
    const age = now - lastAttemptAtMs();
    return reason === "user" ? age >= USER_MIN_AGE_MS : age >= CACHE_MS;
  };

  /** A failure the reading shows as "no reading"; reported so it is not silent. */
  const reportFailure = (step: string, error: unknown): null => {
    captureError(error, {
      fingerprint: ["usage", "antigravity_live_quota", step],
      tags: { area: "antigravity_live_quota", step },
      handled: true,
      level: "warning",
    });
    return null;
  };

  const read = async (): Promise<void> => {
    const key = await accountSignInKey().catch((error: unknown) => reportFailure("sign_in", error));
    signedIn = key !== null;
    if (!key) {
      latest = null;
      return;
    }
    if (latest && latest.signInKey !== key) latest = null;
    const binary = pinnedBinary();
    if (!binary) {
      failedAtMs = Date.now();
      return;
    }
    const usage = await runSlashCommand(binary, "/usage").catch((error: unknown) => reportFailure("usage_spawn", error));
    const groups = usage == null ? null : parseAntigravityUsage(usage);
    if (usage != null && !groups) {
      // agy answered, in a shape this reader does not know (a new agy build).
      reportFailure("usage_parse", new Error(`agy /usage output did not parse (${usage.length} bytes)`));
    }
    if (!groups) {
      failedAtMs = Date.now();
      return;
    }
    // Same cadence as the quota: read only alongside it, never on its own.
    const creditsOut = await runSlashCommand(binary, "/credits").catch((error: unknown) => reportFailure("credits_spawn", error));
    const credits = creditsOut == null ? null : parseAntigravityCredits(creditsOut);
    if (creditsOut != null && credits == null) {
      reportFailure("credits_parse", new Error(`agy /credits output did not parse (${creditsOut.length} bytes)`));
    }
    latest = { groups, credits: credits ?? latest?.credits ?? null, readAtMs: Date.now(), signInKey: key };
    failedAtMs = 0;
  };

  return {
    wantsRead(nowMs = Date.now()) {
      return !inFlight && signedIn !== false && due("automatic", nowMs);
    },
    async poll(context) {
      const now = Date.now();
      const asked = context.reason === "user" || context.onScreen === true;
      if (asked && !inFlight && due(context.reason, now)) {
        inFlight = read().finally(() => {
          inFlight = null;
        });
      }
      // A poll from a surface on screen waits for agy (the other providers
      // are read alongside, so it adds no time unless agy is the slowest).
      if (inFlight && asked) await inFlight;
      if (signedIn === false) return { disposition: "not_signed_in", windows: [], errors: [] };
      const reading = latest as Reading | null;
      // Nothing new since the last poll published it, no reading yet, or the
      // read failed: keep what the snapshot shows (its age included), never an
      // error row. With no reading the band links to Google's page instead.
      if (!reading || reading.readAtMs <= publishedReadAtMs) {
        return { disposition: "preserve_previous", windows: [], errors: [] };
      }
      publishedReadAtMs = reading.readAtMs;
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
