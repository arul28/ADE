import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { Logger } from "../logging/logger";
import { safeJsonParse, writeTextAtomic } from "../shared/utils";
import { doNotTrackRequested, isTruthyEnvFlag } from "../../../shared/doNotTrack";
import {
  isAutomatedTelemetryEnvironment,
  isDevelopmentTelemetryRuntime,
  telemetryEnvironment,
} from "../../../shared/telemetryEnvironment";
import { isAdeCloudComputer } from "../adeCloud/cloudComputerRules";
import type { ReleaseChannel } from "../../../shared/packageChannel";
import { normalizeAdeUsageClientSurface } from "../../../shared/types/usage";
import {
  PRODUCT_ANALYTICS_EVENTS,
  type ProductAnalyticsCapture,
  type ProductAnalyticsCaptureResult,
  type ProductAnalyticsEventName,
  type ProductAnalyticsStatus,
  type ProductAnalyticsSurface,
} from "../../../shared/types/productAnalytics";
import {
  DEDUPE_CACHE_LIMIT,
  DEFAULT_DAILY_BUDGET,
  DEFAULT_DEDUPE_WINDOW_MS,
  EVENT_DAILY_BUDGETS,
  EVENT_MINUTE_BUDGETS,
  INTERNAL_ONLY_EVENTS,
  MAX_HISTORICAL_EVENT_AGE_MS,
  MAX_LOCAL_IDENTIFIER_LENGTH,
  PROCESS_INGRESS_LIMIT_PER_MINUTE,
  productAnalyticsEventContext,
  safeProductAnalyticsString,
  sanitizeProductAnalyticsProperties,
  SEPARATE_ALLOWANCE_EVENTS,
} from "./productAnalyticsPolicy";
import { sanitizeAiGenerationProperties } from "./aiGenerationPolicy";
import { sanitizeExceptionProperties } from "./exceptionPolicy";
import { sanitizeSurveyEventProperties } from "./surveyAnalyticsPolicy";
import { resolveDefaultAdeHome } from "../../../shared/adeDirNames";

/** Events whose properties come from a typed payload the main process built, never from `properties`. */
const TYPED_PAYLOAD_SANITIZERS: Partial<Record<
  ProductAnalyticsEventName,
  (input: ProductAnalyticsCapture) => Record<string, unknown> | null
>> = {
  "survey shown": (input) => sanitizeSurveyEventProperties(input.event, input.survey),
  "survey dismissed": (input) => sanitizeSurveyEventProperties(input.event, input.survey),
  "survey sent": (input) => sanitizeSurveyEventProperties(input.event, input.survey),
  $ai_generation: (input) => sanitizeAiGenerationProperties(input.aiGeneration),
  $exception: (input) => sanitizeExceptionProperties(input.exception),
};

declare const __ADE_POSTHOG_PROJECT_TOKEN__: string | undefined;
declare const __ADE_POSTHOG_HOST__: string | undefined;

const DEFAULT_POSTHOG_HOST = "https://us.i.posthog.com";
const IDENTIFY_DAILY_BUDGET = 3;
const IDENTIFY_MINUTE_BUDGET = 2;
const STATE_LOCK_STALE_MS = 5_000;
/** Fallback stat poll of the opt-out marker; the directory watch is the fast path. */
const OPT_OUT_MARKER_FALLBACK_POLL_MS = 5_000;
const RANDOM_UUID_VALUE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
/**
 * A once-only milestone counts as sent only after delivery is confirmed. One
 * still unconfirmed after this long (the process died, or the network failed)
 * may be sent again, with the same uuid and timestamp so PostHog keeps one.
 */
const MILESTONE_RETRY_AFTER_MS = 2 * 60_000;
const MILESTONE_CONFIRM_ATTEMPTS = 5;

type MilestoneEvent = "ade_app_installed" | "ade_activated";
const PRODUCT_ANALYTICS_SURFACE_LIST: ProductAnalyticsSurface[] = ["desktop", "mobile", "cli", "web", "api"];
type PendingMilestone = { uuid: string; atMs: number };

function isMilestoneEvent(event: ProductAnalyticsEventName): event is MilestoneEvent {
  return event === "ade_app_installed" || event === "ade_activated";
}

type PendingBudgetSummary = {
  sentCount: number;
  droppedCount: number;
  dropReason: string;
};

type ProductAnalyticsQuotaState = {
  day: string;
  accepted: number;
  dropped: number;
  acceptedByEvent: Partial<Record<ProductAnalyticsEventName, number>>;
  minuteWindows: Partial<Record<ProductAnalyticsEventName, number[]>>;
  dedupe: Record<string, number>;
  droppedByReason: Record<string, number>;
  identifyAccepted: number;
  identifyMinuteWindow: number[];
  pendingBudgetSummary?: PendingBudgetSummary;
};

type ProductAnalyticsState = {
  version: 2;
  installationId: string;
  anonymousId: string;
  identifiedUserHash: string | null;
  /** The identified person has `clerk_user_id`; false for an identify sent by an older build. */
  clerkIdOnPerson: boolean;
  hashSalt: string;
  installedAtMs: number;
  installCapturedAtMs: number | null;
  activatedAtMs: number | null;
  /** Milestones sent but not yet confirmed delivered. */
  pendingMilestones: Partial<Record<MilestoneEvent, PendingMilestone>>;
  /** Clients (surfaces) whose first ade_app_opened has been sent. */
  openedSurfaces: ProductAnalyticsSurface[];
  /**
   * The `machine_id` (`machineTelemetryId.ts`) this state was written on. A
   * different one at load means the file was copied to another computer (a
   * migrated or restored ADE home), whose events must not pass as this one's.
   */
  machineId: string | null;
  enabled: boolean;
  /** Oldest usage-ledger timestamp that may be exported under current consent. */
  enabledSinceMs: number | null;
  quota: ProductAnalyticsQuotaState;
};

export type ProductAnalyticsClient = {
  capture(message: {
    distinctId: string;
    event: string;
    properties?: Record<string, unknown>;
    timestamp?: Date;
    uuid?: string;
  }): void;
  flush(): Promise<void>;
  shutdown(timeoutMs?: number, options?: { flush?: boolean }): Promise<void>;
};

type ProductAnalyticsServiceArgs = {
  stateFilePath: string;
  logger: Pick<Logger, "debug" | "warn">;
  appVersion?: string | null;
  runtimeMode: string;
  /** `resolveReleaseChannel` for this process; `unknown` when a caller has none. */
  releaseChannel?: ReleaseChannel | null;
  /**
   * This install's `machine_id`, or null/undefined while it is unknown (not
   * probed yet, or an OS with no machine identifier). Read on every capture, so
   * it must not probe: pass a cached reader (`peekMachineTelemetryId`).
   */
  machineId?: () => string | null | undefined;
  projectToken?: string | null;
  host?: string | null;
  dailyBudget?: number;
  now?: () => number;
  makeClient?: (token: string, host: string) => ProductAnalyticsClient;
};

function bundledProjectToken(): string {
  const bundled = typeof __ADE_POSTHOG_PROJECT_TOKEN__ === "string"
    ? __ADE_POSTHOG_PROJECT_TOKEN__.trim()
    : "";
  return process.env.ADE_POSTHOG_PROJECT_TOKEN?.trim() || bundled;
}

function normalizeProjectToken(value: string | null | undefined): string {
  const token = value?.trim() ?? "";
  return /^phc_[A-Za-z0-9_-]{8,}$/.test(token) ? token : "";
}

/**
 * The public project token and capture host this build sends to, or null when
 * analytics is not configured. The survey service reads active surveys with
 * the same public token; it is never a secret.
 */
export function resolveProductAnalyticsEndpoint(args: {
  projectToken?: string | null;
  host?: string | null;
} = {}): { token: string; host: string } | null {
  const token = normalizeProjectToken(args.projectToken?.trim() || bundledProjectToken());
  const host = normalizeHost(args.host ?? bundledHost());
  return token && host ? { token, host } : null;
}

function bundledHost(): string {
  const bundled = typeof __ADE_POSTHOG_HOST__ === "string"
    ? __ADE_POSTHOG_HOST__.trim()
    : "";
  return process.env.ADE_POSTHOG_HOST?.trim() || bundled;
}

function normalizeHost(value: string | null | undefined): string | null {
  const configured = value?.trim();
  if (!configured) return DEFAULT_POSTHOG_HOST;
  try {
    const parsed = new URL(configured);
    const isLocalHttp = parsed.protocol === "http:"
      && ["localhost", "127.0.0.1", "::1"].includes(parsed.hostname);
    if (parsed.protocol !== "https:" && !isLocalHttp) return null;
    if (parsed.username || parsed.password || parsed.search || parsed.hash) return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

function utcDay(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

function freshQuotaState(nowMs: number): ProductAnalyticsQuotaState {
  return {
    day: utcDay(nowMs),
    accepted: 0,
    dropped: 0,
    acceptedByEvent: {},
    minuteWindows: {},
    dedupe: {},
    droppedByReason: {},
    identifyAccepted: 0,
    identifyMinuteWindow: [],
  };
}

function finiteCount(value: unknown, maximum = 1_000_000_000): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.min(maximum, Math.floor(value))
    : 0;
}

function normalizeQuotaState(value: unknown, nowMs: number): ProductAnalyticsQuotaState {
  if (!value || typeof value !== "object") return freshQuotaState(nowMs);
  const raw = value as Partial<ProductAnalyticsQuotaState>;
  const day = typeof raw.day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(raw.day)
    ? raw.day
    : utcDay(nowMs);
  const acceptedByEvent: Partial<Record<ProductAnalyticsEventName, number>> = {};
  const minuteWindows: Partial<Record<ProductAnalyticsEventName, number[]>> = {};
  for (const event of PRODUCT_ANALYTICS_EVENTS) {
    const accepted = finiteCount(raw.acceptedByEvent?.[event]);
    if (accepted > 0) acceptedByEvent[event] = accepted;
    const recent = Array.isArray(raw.minuteWindows?.[event])
      ? raw.minuteWindows[event]
          .filter((timestamp): timestamp is number =>
            typeof timestamp === "number"
            && Number.isFinite(timestamp)
            && timestamp >= nowMs - 60_000
            && timestamp <= nowMs + 60_000)
          .slice(-EVENT_MINUTE_BUDGETS[event])
      : [];
    if (recent.length > 0) minuteWindows[event] = recent;
  }
  const dedupeEntries = raw.dedupe && typeof raw.dedupe === "object"
    ? Object.entries(raw.dedupe)
        .filter((entry): entry is [string, number] =>
          /^[0-9a-f]{32}$/i.test(entry[0])
          && typeof entry[1] === "number"
          && Number.isFinite(entry[1])
          && entry[1] >= nowMs - MAX_HISTORICAL_EVENT_AGE_MS
          && entry[1] <= nowMs + 60_000)
        .sort((a, b) => a[1] - b[1])
        .slice(-DEDUPE_CACHE_LIMIT)
    : [];
  const droppedByReason: Record<string, number> = {};
  if (raw.droppedByReason && typeof raw.droppedByReason === "object") {
    for (const [reason, count] of Object.entries(raw.droppedByReason)) {
      if (/^[a-z_]{1,40}$/.test(reason)) droppedByReason[reason] = finiteCount(count);
    }
  }
  const pending = raw.pendingBudgetSummary;
  const pendingBudgetSummary = pending && typeof pending === "object"
    ? {
        sentCount: finiteCount(pending.sentCount),
        droppedCount: finiteCount(pending.droppedCount),
        dropReason: typeof pending.dropReason === "string" && /^[a-z_]{1,40}$/.test(pending.dropReason)
          ? pending.dropReason
          : "none",
      }
    : undefined;
  return {
    day,
    accepted: finiteCount(raw.accepted),
    dropped: finiteCount(raw.dropped),
    acceptedByEvent,
    minuteWindows,
    dedupe: Object.fromEntries(dedupeEntries),
    droppedByReason,
    identifyAccepted: finiteCount(raw.identifyAccepted, IDENTIFY_DAILY_BUDGET),
    identifyMinuteWindow: Array.isArray(raw.identifyMinuteWindow)
      ? raw.identifyMinuteWindow
          .filter((timestamp): timestamp is number =>
            typeof timestamp === "number"
            && Number.isFinite(timestamp)
            && timestamp >= nowMs - 60_000
            && timestamp <= nowMs + 60_000)
          .map((timestamp) => Math.max(0, Math.floor(timestamp)))
          .slice(-IDENTIFY_MINUTE_BUDGET)
      : [],
    ...(pendingBudgetSummary ? { pendingBudgetSummary } : {}),
  };
}

function createInitialState(nowMs: number): ProductAnalyticsState {
  const installationId = `ade_${randomBytes(16).toString("hex")}`;
  return {
    version: 2,
    installationId,
    anonymousId: installationId,
    identifiedUserHash: null,
    clerkIdOnPerson: false,
    hashSalt: randomBytes(32).toString("hex"),
    installedAtMs: nowMs,
    installCapturedAtMs: null,
    activatedAtMs: null,
    pendingMilestones: {},
    openedSurfaces: [],
    machineId: null,
    enabled: true,
    enabledSinceMs: nowMs,
    quota: freshQuotaState(nowMs),
  };
}

function createFailClosedState(nowMs: number): ProductAnalyticsState {
  const state = createInitialState(nowMs);
  state.enabled = false;
  state.enabledSinceMs = null;
  state.quota.accepted = 1_000_000_000;
  state.quota.dropped = 1_000_000_000;
  state.quota.droppedByReason.state_invalid = 1_000_000_000;
  return state;
}

function normalizeState(value: unknown, nowMs: number): ProductAnalyticsState | null {
  if (!value || typeof value !== "object") return null;
  const parsed = value as Omit<Partial<ProductAnalyticsState>, "version"> & { version?: number };
  if (
    parsed.version !== 1
    && parsed.version !== 2
  ) return null;
  if (
    typeof parsed.installationId !== "string"
    || !/^ade_[0-9a-f]{32}$/i.test(parsed.installationId)
  ) return null;
  const enabled = parsed.enabled !== false;
  const migratedLegacyState = parsed.version === 1;
  const anonymousId = !migratedLegacyState
    && typeof parsed.anonymousId === "string"
    && /^ade_[0-9a-f]{32}$/i.test(parsed.anonymousId)
    ? parsed.anonymousId
    : parsed.installationId;
  const identifiedUserHash = !migratedLegacyState
    && typeof parsed.identifiedUserHash === "string"
    && /^ade_user_[0-9a-f]{32}$/i.test(parsed.identifiedUserHash)
    ? parsed.identifiedUserHash
    : null;
  const installedAtMs = !migratedLegacyState
    && typeof parsed.installedAtMs === "number"
    && Number.isFinite(parsed.installedAtMs)
    ? Math.max(0, Math.min(nowMs, Math.floor(parsed.installedAtMs)))
    : nowMs;
  const milestone = (candidate: unknown): number | null =>
    typeof candidate === "number" && Number.isFinite(candidate)
      ? Math.max(installedAtMs, Math.min(nowMs, Math.floor(candidate)))
      : null;
  const pendingMilestones: Partial<Record<MilestoneEvent, PendingMilestone>> = {};
  if (!migratedLegacyState && parsed.pendingMilestones && typeof parsed.pendingMilestones === "object") {
    for (const event of ["ade_app_installed", "ade_activated"] as const) {
      const pending = parsed.pendingMilestones[event];
      const atMs = milestone(pending?.atMs);
      if (pending && typeof pending.uuid === "string" && RANDOM_UUID_VALUE.test(pending.uuid) && atMs != null) {
        pendingMilestones[event] = { uuid: pending.uuid.toLowerCase(), atMs };
      }
    }
  }
  return {
    version: 2,
    installationId: parsed.installationId,
    anonymousId,
    identifiedUserHash,
    clerkIdOnPerson: parsed.clerkIdOnPerson === true,
    hashSalt: typeof parsed.hashSalt === "string" && /^[0-9a-f]{64}$/i.test(parsed.hashSalt)
      ? parsed.hashSalt
      : randomBytes(32).toString("hex"),
    installedAtMs,
    // Existing v1 installations must not be mislabeled as fresh installs or
    // newly activated merely because they upgraded to the v2 analytics state.
    installCapturedAtMs: migratedLegacyState ? nowMs : milestone(parsed.installCapturedAtMs),
    activatedAtMs: migratedLegacyState ? nowMs : milestone(parsed.activatedAtMs),
    pendingMilestones,
    // A state written before first opens were tracked belongs to an install
    // that has opened before; it reports no first open on any client.
    openedSurfaces: Array.isArray(parsed.openedSurfaces)
      ? PRODUCT_ANALYTICS_SURFACE_LIST.filter((surface) => parsed.openedSurfaces?.some((opened) => normalizeAdeUsageClientSurface(opened) === surface))
      : [...PRODUCT_ANALYTICS_SURFACE_LIST],
    machineId: typeof parsed.machineId === "string" && MACHINE_ID_VALUE.test(parsed.machineId)
      ? parsed.machineId
      : null,
    enabled,
    enabledSinceMs: enabled
      ? (typeof parsed.enabledSinceMs === "number" && Number.isFinite(parsed.enabledSinceMs)
          ? Math.max(0, Math.min(nowMs, Math.floor(parsed.enabledSinceMs)))
          : nowMs)
      : null,
    quota: normalizeQuotaState(parsed.quota, nowMs),
  };
}

const MACHINE_ID_VALUE = /^[0-9a-f]{16}$/;

/**
 * The state as this machine may use it. A state written on another computer
 * (the whole ADE home copied or restored onto a new one) keeps its consent and
 * the signed-in person, but gets a new installation id, anonymous id and
 * hashing salt: the two computers are two installs, and the copy must not
 * send events under the original's anonymous id or hash its projects to the
 * same values. A state from before `machineId` existed simply adopts this one.
 * Returns whether anything changed, so the caller (which holds the lock)
 * writes it.
 */
function adoptMachineId(state: ProductAnalyticsState, machineId: string | null | undefined): boolean {
  if (!machineId || !MACHINE_ID_VALUE.test(machineId) || state.machineId === machineId) return false;
  if (state.machineId) {
    const installationId = `ade_${randomBytes(16).toString("hex")}`;
    state.installationId = installationId;
    state.anonymousId = installationId;
    state.hashSalt = randomBytes(32).toString("hex");
    // Dedupe keys are hashed with the salt; the old ones match nothing now.
    state.quota.dedupe = {};
  }
  state.machineId = machineId;
  return true;
}

function readState(filePath: string, nowMs: number): ProductAnalyticsState {
  let existingText: string | null = null;
  try {
    existingText = fs.readFileSync(filePath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") return createFailClosedState(nowMs);
  }
  if (existingText != null) {
    const normalized = normalizeState(
      safeJsonParse<Partial<ProductAnalyticsState>>(existingText, {}),
      nowMs,
    );
    // Never replace an existing malformed state with default-on consent or a
    // fresh quota. A user can explicitly re-enable analytics to recover it.
    return normalized ?? createFailClosedState(nowMs);
  }
  const state = createInitialState(nowMs);
  fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  try {
    fs.writeFileSync(filePath, `${JSON.stringify(state, null, 2)}\n`, { flag: "wx", mode: 0o600 });
    return state;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      const winner = normalizeState(
        safeJsonParse<Partial<ProductAnalyticsState>>(fs.readFileSync(filePath, "utf8"), {}),
        nowMs,
      );
      return winner ?? createFailClosedState(nowMs);
    }
    writeTextAtomic(filePath, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
    return state;
  }
}

function readExistingState(filePath: string, nowMs: number): ProductAnalyticsState | null {
  try {
    const normalized = normalizeState(
      safeJsonParse<Partial<ProductAnalyticsState>>(fs.readFileSync(filePath, "utf8"), {}),
      nowMs,
    );
    return normalized ?? createFailClosedState(nowMs);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT"
      ? null
      : createFailClosedState(nowMs);
  }
}

function writeState(filePath: string, state: ProductAnalyticsState): void {
  writeTextAtomic(filePath, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
}

function tryAcquireStateLock(filePath: string): (() => void) | null {
  const lockPath = `${filePath}.lock`;
  fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  while (true) {
    try {
      fs.mkdirSync(lockPath, { mode: 0o700 });
      return () => {
        try {
          fs.rmdirSync(lockPath);
        } catch {
          // A stale-lock cleanup racing this release is harmless.
        }
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      try {
        if (Date.now() - fs.statSync(lockPath).mtimeMs > STATE_LOCK_STALE_MS) {
          fs.rmSync(lockPath, { recursive: true, force: true });
          continue;
        }
      } catch {
        continue;
      }
      // Analytics must never stall Electron's main thread. Contended callers
      // fail closed and let the next capture/status refresh observe disk state.
      return null;
    }
  }
}

function incrementDrop(quota: ProductAnalyticsQuotaState, reason: string): void {
  quota.dropped = Math.min(1_000_000_000, quota.dropped + 1);
  quota.droppedByReason[reason] = Math.min(
    1_000_000_000,
    (quota.droppedByReason[reason] ?? 0) + 1,
  );
}

function primaryDropReason(quota: ProductAnalyticsQuotaState): string {
  return Object.entries(quota.droppedByReason)
    .sort((a, b) => b[1] - a[1])[0]?.[0] ?? "none";
}

function rollQuotaDay(state: ProductAnalyticsState, nowMs: number): ProductAnalyticsState {
  const nextDay = utcDay(nowMs);
  if (state.quota.day === nextDay) return state;
  const previous = state.quota;
  const existing = previous.pendingBudgetSummary;
  const hasCurrentSummary = previous.accepted > 0 || previous.dropped > 0;
  const pendingBudgetSummary = existing || hasCurrentSummary
    ? {
        sentCount: Math.min(1_000_000_000, (existing?.sentCount ?? 0) + previous.accepted),
        droppedCount: Math.min(1_000_000_000, (existing?.droppedCount ?? 0) + previous.dropped),
        dropReason: existing?.dropReason && existing.dropReason !== "none"
          ? existing.dropReason
          : primaryDropReason(previous),
      }
    : undefined;
  return {
    ...state,
    quota: {
      ...freshQuotaState(nowMs),
      ...(pendingBudgetSummary ? { pendingBudgetSummary } : {}),
    },
  };
}

function makePostHogClient(token: string, host: string, options: { stillEnabled?: () => boolean } = {}): ProductAnalyticsClient {
  type Message = Parameters<ProductAnalyticsClient["capture"]>[0];
  const stillEnabled = options.stillEnabled ?? (() => true);
  const captureUrl = `${host}/i/v0/e/`;
  const queue: Message[] = [];
  const activeControllers = new Set<AbortController>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let flushPromise: Promise<void> | null = null;
  let stopped = false;

  const send = async (message: Message): Promise<void> => {
    const payload = {
      api_key: token,
      distinct_id: message.distinctId,
      event: message.event,
      properties: message.properties ?? {},
      ...(message.timestamp ? { timestamp: message.timestamp.toISOString() } : {}),
      ...(message.uuid ? { uuid: message.uuid } : {}),
    };
    let lastError: unknown = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (stopped) throw new Error("PostHog analytics client is stopped");
      const controller = new AbortController();
      activeControllers.add(controller);
      const timeout = setTimeout(() => controller.abort(), 5_000);
      timeout.unref?.();
      try {
        const response = await fetch(captureUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
          signal: controller.signal,
          credentials: "omit",
          referrerPolicy: "no-referrer",
        });
        if (response.ok) return;
        lastError = new Error(`PostHog capture returned ${response.status}`);
        if (response.status < 500 && response.status !== 429) break;
      } catch (error) {
        lastError = error;
        if (stopped) break;
      } finally {
        clearTimeout(timeout);
        activeControllers.delete(controller);
      }
    }
    throw lastError instanceof Error ? lastError : new Error("PostHog capture failed");
  };

  const drain = async (): Promise<void> => {
    // The marker is re-read here, not only where the client was created: this
    // runs from the flush timer and the retry loop, so a withdrawal made while
    // events waited must drop them rather than send them.
    if (!stillEnabled()) {
      queue.splice(0, queue.length);
      return;
    }
    const batch = queue.splice(0, 50);
    const results = await Promise.allSettled(batch.map(send));
    const failed = results.find((result) => result.status === "rejected");
    if (failed?.status === "rejected") throw failed.reason;
  };

  const flush = async (): Promise<void> => {
    if (stopped) return;
    if (timer) clearTimeout(timer);
    timer = null;
    if (flushPromise) await flushPromise;
    while (queue.length > 0) {
      flushPromise = drain().finally(() => {
        flushPromise = null;
      });
      await flushPromise;
    }
  };

  const schedule = (): void => {
    if (queue.length >= 20) {
      void flush().catch(() => {});
      return;
    }
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      void flush().catch(() => {});
    }, 10_000);
    timer.unref?.();
  };

  const stopWithoutFlush = (): void => {
    stopped = true;
    if (timer) clearTimeout(timer);
    timer = null;
    queue.splice(0, queue.length);
    for (const controller of activeControllers) controller.abort();
  };

  return {
    capture(message) {
      if (stopped) throw new Error("PostHog analytics client is stopped");
      if (queue.length >= 200) throw new Error("PostHog analytics queue is full");
      queue.push(message);
      schedule();
    },
    flush,
    async shutdown(timeoutMs = 2_000, options) {
      if (options?.flush === false) {
        stopWithoutFlush();
        await flushPromise?.catch(() => {});
        return;
      }
      const flushTask = flush();
      let deadline: ReturnType<typeof setTimeout> | null = null;
      const deadlineTask = new Promise<void>((resolve) => {
        deadline = setTimeout(() => {
          stopWithoutFlush();
          resolve();
        }, Math.max(0, timeoutMs));
        deadline.unref?.();
      });
      await Promise.race([flushTask.catch(() => {}), deadlineTask]);
      if (deadline) clearTimeout(deadline);
      stopWithoutFlush();
      await flushTask.catch(() => {});
    },
  };
}

export function createProductAnalyticsService(args: ProductAnalyticsServiceArgs) {
  const now = args.now ?? Date.now;
  const token = normalizeProjectToken(args.projectToken?.trim() || bundledProjectToken());
  const host = normalizeHost(args.host ?? bundledHost());
  const appVersion = safeProductAnalyticsString(args.appVersion?.trim() ?? "") ?? "unknown";
  const releaseChannel: ReleaseChannel | "unknown" = args.releaseChannel ?? "unknown";
  const currentMachineId = (): string | null => {
    try {
      const id = args.machineId?.();
      return typeof id === "string" && MACHINE_ID_VALUE.test(id) ? id : null;
    } catch {
      return null;
    }
  };
  /** `machine_id` on every event, when this install has one. */
  const machineProperty = (): Record<string, string> => {
    const id = currentMachineId();
    return id ? { machine_id: id } : {};
  };
  /** The state under the lock the caller holds, reconciled with this machine. */
  const loadLockedState = (): ProductAnalyticsState => {
    const loaded = rollQuotaDay(readState(args.stateFilePath, now()), now());
    if (adoptMachineId(loaded, currentMachineId())) {
      writeState(args.stateFilePath, loaded);
      args.logger.debug("product_analytics.machine_adopted", {});
    }
    return loaded;
  };
  const dailyBudget = Math.max(25, Math.min(2_000, Math.floor(args.dailyBudget ?? DEFAULT_DAILY_BUDGET)));
  // State stays lazy so builds without a valid public project token have zero
  // analytics filesystem or module-startup cost. Every configured path catches
  // state failures and fails closed without affecting ADE startup.
  let state = createInitialState(now());
  let client: ProductAnalyticsClient | null = null;
  let ingressTimestamps: number[] = [];
  let pendingIngressDrops = 0;
  const optOutMarkerPath = `${args.stateFilePath}.disabled`;
  // Team installs mark themselves with ADE_ANALYTICS_INTERNAL=1 or an empty
  // `<state file>.internal` marker. That is the only thing `$identify` may
  // raise on the person: a development sign-in must not, because the flag is
  // never lowered and the person filter would then hide their real usage.
  let teamInstall: boolean | null = null;
  const isTeamInstall = (): boolean => {
    if (teamInstall == null) {
      teamInstall = process.env.ADE_ANALYTICS_INTERNAL === "1"
        || fs.existsSync(`${args.stateFilePath}.internal`);
    }
    return teamInstall;
  };
  const isInternalEvent = (): boolean =>
    isTeamInstall()
    || isAutomatedTelemetryEnvironment()
    || isDevelopmentTelemetryRuntime({
      runtimeMode: args.runtimeMode,
      releaseChannel,
    });
  const telemetryProperties = (): Record<string, unknown> => ({
    is_internal: isInternalEvent(),
    release_channel: releaseChannel,
    environment: telemetryEnvironment({ releaseChannel, runtimeMode: args.runtimeMode }),
    ...(isAdeCloudComputer() ? { ade_cloud: true } : {}),
  });
  let volatileOptOut = false;
  let optOutCanRecoverFromPersistedOptIn = false;
  let optOutWatcherStarted = false;
  let optOutDirectoryWatcher: fs.FSWatcher | null = null;

  const cancelClientForOptOut = (canRecoverFromPersistedOptIn = false): void => {
    volatileOptOut = true;
    optOutCanRecoverFromPersistedOptIn ||= canRecoverFromPersistedOptIn;
    state = { ...state, enabled: false, enabledSinceMs: null };
    const current = client;
    client = null;
    if (current) {
      void current.shutdown(1_500, { flush: false }).catch(() => {});
    }
  };

  const reconcileOptOutMarker = (): boolean => {
    if (fs.existsSync(optOutMarkerPath)) {
      cancelClientForOptOut(true);
      return true;
    }

    // Another ADE process may have completed an explicit opt-in by first
    // persisting enabled=true and then removing the shared disable marker.
    // Re-read that durable preference before clearing the process-local latch;
    // a missing/malformed/disabled state remains fail-closed.
    if (volatileOptOut && optOutCanRecoverFromPersistedOptIn) {
      const persisted = readExistingState(args.stateFilePath, now());
      if (persisted?.enabled) {
        state = rollQuotaDay(persisted, now());
        volatileOptOut = false;
        optOutCanRecoverFromPersistedOptIn = false;
      }
    }
    return volatileOptOut;
  };

  const isLocallyOptedOut = (): boolean => reconcileOptOutMarker();

  const onOptOutMarkerChanged = (): void => {
    reconcileOptOutMarker();
  };

  const startOptOutWatcher = (): void => {
    if (optOutWatcherStarted) return;
    optOutWatcherStarted = true;
    try {
      const markerName = path.basename(optOutMarkerPath);
      optOutDirectoryWatcher = fs.watch(path.dirname(optOutMarkerPath), { persistent: false }, (_event, filename) => {
        if (filename == null || filename.toString() === markerName) reconcileOptOutMarker();
      });
      optOutDirectoryWatcher.on("error", () => {
        optOutDirectoryWatcher?.close();
        optOutDirectoryWatcher = null;
      });
    } catch {
      optOutDirectoryWatcher = null;
    }
    // Polling remains as a portable fallback for filesystems that coalesce or
    // do not support native directory notifications. It is slow on purpose:
    // every capture checks the marker itself (`effective`), so the poll only
    // stops an idle client sooner, and a 100 ms poll woke the brain 10 times a
    // second all day.
    fs.watchFile(optOutMarkerPath, { interval: OPT_OUT_MARKER_FALLBACK_POLL_MS, persistent: false }, onOptOutMarkerChanged);
  };

  const stopOptOutWatcher = (): void => {
    if (!optOutWatcherStarted) return;
    optOutWatcherStarted = false;
    optOutDirectoryWatcher?.close();
    optOutDirectoryWatcher = null;
    fs.unwatchFile(optOutMarkerPath, onOptOutMarkerChanged);
  };

  // `DO_NOT_TRACK=1` is the environment opt-out. It sits here with the other
  // runtime gates, so capture, identify, status and export all honor it.
  const isRuntimeDisabled = () =>
    process.env.ADE_DISABLE_PRODUCT_ANALYTICS === "1"
    || doNotTrackRequested()
    || isAutomatedTelemetryEnvironment()
    || (
      (
        process.env.NODE_ENV === "development"
        || args.runtimeMode === "desktop_development"
        || isTruthyEnvFlag(process.env.ADE_DEV_BRAIN)
        || releaseChannel === "development"
      )
      && process.env.ADE_ENABLE_PRODUCT_ANALYTICS_IN_DEVELOPMENT !== "1"
    )
    || process.env.NODE_ENV === "test"
    || process.env.VITEST === "true";

  const effective = (currentState = state) =>
    Boolean(token && host)
    && currentState.enabled
    && !isLocallyOptedOut()
    && !isRuntimeDisabled();

  const ensureClient = (currentState: ProductAnalyticsState): ProductAnalyticsClient | null => {
    if (!effective(currentState) || !host) return null;
    if (!client) {
      client = (args.makeClient ?? makePostHogClient)(token, host, {
        // Checked again by each drain: the opt-out marker can change while
        // events wait in the client's queue.
        stillEnabled: () => !isLocallyOptedOut() && !isRuntimeDisabled(),
      });
      startOptOutWatcher();
      if (isLocallyOptedOut()) {
        cancelClientForOptOut();
        return null;
      }
    }
    return client;
  };

  const emitPendingBudgetSummary = (
    currentState: ProductAnalyticsState,
    posthog: ProductAnalyticsClient,
  ): void => {
    const summary = currentState.quota.pendingBudgetSummary;
    if (!summary) return;
    delete currentState.quota.pendingBudgetSummary;
    if (
      currentState.quota.accepted >= dailyBudget
      || (currentState.quota.acceptedByEvent.ade_analytics_budget ?? 0) >= EVENT_DAILY_BUDGETS.ade_analytics_budget
    ) {
      incrementDrop(currentState.quota, "daily_budget");
      return;
    }
    try {
      currentState.quota.accepted += 1;
      currentState.quota.acceptedByEvent.ade_analytics_budget =
        (currentState.quota.acceptedByEvent.ade_analytics_budget ?? 0) + 1;
      currentState.quota.minuteWindows.ade_analytics_budget = [now()];
      writeState(args.stateFilePath, currentState);
      posthog.capture({
        distinctId: currentState.identifiedUserHash ?? currentState.anonymousId,
        event: "ade_analytics_budget",
        properties: {
          surface: "api",
          ...productAnalyticsEventContext("ade_analytics_budget", "api", null),
          ...telemetryProperties(),
          ...machineProperty(),
          sent_count: summary.sentCount,
          dropped_count: summary.droppedCount,
          drop_reason: summary.dropReason,
          app_version: appVersion,
          runtime_mode: safeProductAnalyticsString(args.runtimeMode) ?? "unknown",
          platform: process.platform,
          arch: process.arch,
          $process_person_profile: false,
          $geoip_disable: true,
        },
        uuid: randomUUID(),
      });
    } catch (error) {
      incrementDrop(currentState.quota, "transport_error");
      writeState(args.stateFilePath, currentState);
      args.logger.debug("product_analytics.budget_capture_failed", {
        errorKind: error instanceof Error ? error.name : "unknown",
      });
    }
  };

  const opaqueId = (kind: "project" | "session", value: string | null | undefined): string | null => {
    if (typeof value !== "string" || value.length > MAX_LOCAL_IDENTIFIER_LENGTH) return null;
    const normalized = value.trim();
    if (!normalized) return null;
    return createHash("sha256")
      .update(`${state.hashSalt}:${kind}:${normalized}`)
      .digest("hex")
      .slice(0, 24);
  };

  const identifyAccount = (userId: string | null | undefined): ProductAnalyticsCaptureResult => {
    const normalizedUserId = typeof userId === "string" && userId.length <= MAX_LOCAL_IDENTIFIER_LENGTH
      ? userId.trim()
      : "";
    if (!normalizedUserId) return { accepted: false, reason: "invalid_event" };
    if (!token || !host) return { accepted: false, reason: "not_configured" };
    if (isRuntimeDisabled() || isLocallyOptedOut()) return { accepted: false, reason: "disabled" };

    const userHash = `ade_user_${createHash("sha256")
      .update(`ade-product-analytics-account-v1:${normalizedUserId}`)
      .digest("hex")
      .slice(0, 32)}`;
    let release: (() => void) | null = null;
    try {
      release = tryAcquireStateLock(args.stateFilePath);
      if (!release) return { accepted: false, reason: "rate_limited" };
      state = loadLockedState();
      if (!state.enabled) return { accepted: false, reason: "disabled" };
      // An account identified by a build before `clerk_user_id` existed is
      // identified once more, so its person gets the id.
      const sameAccount = state.identifiedUserHash === userHash;
      if (sameAccount && state.clerkIdOnPerson) return { accepted: false, reason: "duplicate" };
      const posthog = ensureClient(state);
      if (!posthog) return { accepted: false, reason: "disabled" };
      // A rollover summary belongs to the identity that accumulated it. Emit
      // it before detaching that account so an account switch cannot attribute
      // the prior account's quota usage to the new anonymous or known user.
      emitPendingBudgetSummary(state, posthog);
      // Detach the prior account before attempting the new identify. If the
      // identify is then suppressed by a quota or transport failure, later
      // events remain anonymous instead of leaking into the prior account.
      if (state.identifiedUserHash && !sameAccount) {
        state.anonymousId = `ade_${randomBytes(16).toString("hex")}`;
        state.identifiedUserHash = null;
        writeState(args.stateFilePath, state);
      }
      if (state.quota.accepted >= dailyBudget || state.quota.identifyAccepted >= IDENTIFY_DAILY_BUDGET) {
        incrementDrop(state.quota, "daily_budget");
        writeState(args.stateFilePath, state);
        return { accepted: false, reason: "daily_budget" };
      }
      const nowMs = now();
      const recent = state.quota.identifyMinuteWindow.filter((timestamp) =>
        timestamp >= nowMs - 60_000 && timestamp <= nowMs + 60_000);
      if (recent.length >= IDENTIFY_MINUTE_BUDGET) {
        incrementDrop(state.quota, "rate_limited");
        writeState(args.stateFilePath, state);
        return { accepted: false, reason: "rate_limited" };
      }
      if (state.quota.accepted >= dailyBudget) {
        incrementDrop(state.quota, "daily_budget");
        writeState(args.stateFilePath, state);
        return { accepted: false, reason: "daily_budget" };
      }

      const previousAnonymousId = state.anonymousId;
      const previousIdentifiedUserHash = state.identifiedUserHash;
      const anonymousId = state.anonymousId;
      state.identifiedUserHash = userHash;
      state.clerkIdOnPerson = true;
      state.quota.accepted += 1;
      state.quota.identifyAccepted += 1;
      recent.push(nowMs);
      state.quota.identifyMinuteWindow = recent;
      writeState(args.stateFilePath, state);
      try {
        posthog.capture({
          distinctId: userHash,
          event: "$identify",
          properties: {
            $anon_distinct_id: anonymousId,
            // On the event, not on the person. A development sign-in is
            // internal here and still does not raise the person flag.
            ...telemetryProperties(),
            $set: {
              plan: "free",
              platform: process.platform,
              app_version: appVersion,
              // The Clerk user id, so a person can be found in Clerk. The
              // distinct id stays the hash every ADE client and the sign-up
              // webhook use, which keeps one person one person.
              clerk_user_id: normalizedUserId,
              // Only ever raised, never lowered, and only for an explicit team
              // install. The account directory marks ADE's own accounts
              // internal from Clerk, and a sign-in on an unmarked machine
              // must not undo that. A development runtime tags its events
              // internal without marking the account.
              ...(isTeamInstall() ? { is_internal: true } : {}),
            },
            $geoip_disable: true,
          },
          uuid: randomUUID(),
        });
      } catch (error) {
        state.anonymousId = previousAnonymousId;
        state.identifiedUserHash = previousIdentifiedUserHash;
        state.clerkIdOnPerson = false;
        state.quota.accepted = Math.max(0, state.quota.accepted - 1);
        state.quota.identifyAccepted = Math.max(0, state.quota.identifyAccepted - 1);
        recent.pop();
        state.quota.identifyMinuteWindow = recent;
        incrementDrop(state.quota, "transport_error");
        writeState(args.stateFilePath, state);
        args.logger.debug("product_analytics.identify_failed", {
          errorKind: error instanceof Error ? error.name : "unknown",
        });
        return { accepted: false, reason: "transport_error" };
      }
      return { accepted: true, reason: "accepted" };
    } catch (error) {
      args.logger.debug("product_analytics.identify_state_failed", {
        errorKind: error instanceof Error ? error.name : "unknown",
      });
      return { accepted: false, reason: "transport_error" };
    } finally {
      release?.();
    }
  };

  const resetAccountIdentity = (): boolean => {
    if (!fs.existsSync(args.stateFilePath)) return false;
    let release: (() => void) | null = null;
    try {
      release = tryAcquireStateLock(args.stateFilePath);
      if (!release) return false;
      state = loadLockedState();
      if (!state.identifiedUserHash) return false;
      state = {
        ...state,
        anonymousId: `ade_${randomBytes(16).toString("hex")}`,
        identifiedUserHash: null,
      };
      writeState(args.stateFilePath, state);
      return true;
    } catch (error) {
      args.logger.debug("product_analytics.identity_reset_failed", {
        errorKind: error instanceof Error ? error.name : "unknown",
      });
      return false;
    } finally {
      release?.();
    }
  };

  const confirmMilestone = (event: MilestoneEvent, uuid: string, attempt: number): void => {
    let release: (() => void) | null = null;
    try {
      release = tryAcquireStateLock(args.stateFilePath);
      if (!release) {
        if (attempt + 1 < MILESTONE_CONFIRM_ATTEMPTS) {
          setTimeout(() => confirmMilestone(event, uuid, attempt + 1), 500).unref?.();
        }
        return;
      }
      const current = readExistingState(args.stateFilePath, now());
      const pending = current?.pendingMilestones[event];
      if (!current || !pending || pending.uuid !== uuid) return;
      if (event === "ade_app_installed") current.installCapturedAtMs = pending.atMs;
      else current.activatedAtMs = pending.atMs;
      delete current.pendingMilestones[event];
      writeState(args.stateFilePath, current);
      state = rollQuotaDay(current, now());
    } catch (error) {
      args.logger.debug("product_analytics.milestone_confirm_failed", {
        errorKind: error instanceof Error ? error.name : "unknown",
      });
    } finally {
      release?.();
    }
  };

  const captureImpl = (
    input: ProductAnalyticsCapture,
    allowInternal: boolean,
  ): ProductAnalyticsCaptureResult => {
    if (!token || !host) return { accepted: false, reason: "not_configured" };
    if (isRuntimeDisabled() || isLocallyOptedOut()) {
      if (isLocallyOptedOut()) cancelClientForOptOut();
      return { accepted: false, reason: "disabled" };
    }
    const ingressNow = now();
    ingressTimestamps = ingressTimestamps.filter((timestamp) => timestamp >= ingressNow - 60_000);
    if (ingressTimestamps.length >= PROCESS_INGRESS_LIMIT_PER_MINUTE) {
      pendingIngressDrops = Math.min(1_000_000, pendingIngressDrops + 1);
      return { accepted: false, reason: "rate_limited" };
    }
    ingressTimestamps.push(ingressNow);
    let release: (() => void) | null = null;
    try {
      release = tryAcquireStateLock(args.stateFilePath);
      if (!release) {
        pendingIngressDrops = Math.min(1_000_000, pendingIngressDrops + 1);
        return { accepted: false, reason: "rate_limited" };
      }
      state = loadLockedState();
      if (pendingIngressDrops > 0) {
        state.quota.dropped = Math.min(1_000_000_000, state.quota.dropped + pendingIngressDrops);
        state.quota.droppedByReason.rate_limited = Math.min(
          1_000_000_000,
          (state.quota.droppedByReason.rate_limited ?? 0) + pendingIngressDrops,
        );
        pendingIngressDrops = 0;
      }
      const drop = (reason: ProductAnalyticsCaptureResult["reason"]): ProductAnalyticsCaptureResult => {
        if (reason !== "not_configured" && reason !== "disabled") incrementDrop(state.quota, reason);
        writeState(args.stateFilePath, state);
        return { accepted: false, reason };
      };
      if (!state.enabled) return { accepted: false, reason: "disabled" };
      if (!input || typeof input !== "object" || !(PRODUCT_ANALYTICS_EVENTS as readonly string[]).includes(input.event)) {
        return drop("invalid_event");
      }
      if (!allowInternal && INTERNAL_ONLY_EVENTS.has(input.event)) return drop("invalid_event");
      const surface = normalizeAdeUsageClientSurface(input.surface);
      if (!surface) return drop("invalid_surface");
      if (input.event === "ade_app_installed" && state.installCapturedAtMs != null) {
        return { accepted: false, reason: "duplicate" };
      }
      if (input.event === "ade_activated" && state.activatedAtMs != null) {
        return { accepted: false, reason: "duplicate" };
      }
      const pendingMilestone = isMilestoneEvent(input.event) ? state.pendingMilestones[input.event] : undefined;
      if (pendingMilestone && now() - pendingMilestone.atMs < MILESTONE_RETRY_AFTER_MS) {
        return { accepted: false, reason: "duplicate" };
      }

      const posthog = ensureClient(state);
      if (!posthog) return { accepted: false, reason: "disabled" };
      emitPendingBudgetSummary(state, posthog);
      const separateAllowance = SEPARATE_ALLOWANCE_EVENTS.has(input.event);
      if (!separateAllowance && state.quota.accepted >= dailyBudget) return drop("daily_budget");
      if ((state.quota.acceptedByEvent[input.event] ?? 0) >= EVENT_DAILY_BUDGETS[input.event]) {
        return drop("daily_budget");
      }

      const nowMs = now();
      const minuteCutoff = nowMs - 60_000;
      const recent = (state.quota.minuteWindows[input.event] ?? [])
        .filter((timestamp) => timestamp >= minuteCutoff);
      if (recent.length >= EVENT_MINUTE_BUDGETS[input.event]) return drop("rate_limited");

      const rawDedupeKey = typeof input.dedupeKey === "string"
        && input.dedupeKey.length <= MAX_LOCAL_IDENTIFIER_LENGTH
        ? input.dedupeKey.trim()
        : "";
      const dedupeKey = rawDedupeKey
        ? createHash("sha256")
            .update(`${state.hashSalt}:dedupe:${rawDedupeKey}`)
            .digest("hex")
            .slice(0, 32)
        : null;
      if (dedupeKey) {
        const minimumIntervalMs = Math.max(
          1_000,
          Math.min(
            MAX_HISTORICAL_EVENT_AGE_MS,
          Number.isFinite(input.minimumIntervalMs)
            ? Math.floor(input.minimumIntervalMs as number)
            : DEFAULT_DEDUPE_WINDOW_MS,
          ),
        );
        const previous = state.quota.dedupe[dedupeKey];
        if (previous != null && nowMs - previous < minimumIntervalMs) return drop("duplicate");
      }

      // Survey, LLM and error events build their properties from a typed
      // payload; every other event goes through the allowlist.
      const typedSanitizer = TYPED_PAYLOAD_SANITIZERS[input.event];
      const typedProperties = typedSanitizer ? typedSanitizer(input) : null;
      if (typedSanitizer && !typedProperties) return drop("invalid_event");
      const eventProperties = typedProperties ?? sanitizeProductAnalyticsProperties(input.event, input.properties);
      const properties: Record<string, unknown> = {
        ...eventProperties,
        surface,
        ...productAnalyticsEventContext(input.event, surface, typedProperties ?? input.properties),
        ...telemetryProperties(),
        ...machineProperty(),
        app_version: appVersion,
        runtime_mode: safeProductAnalyticsString(args.runtimeMode) ?? "unknown",
        platform: process.platform,
        arch: process.arch,
        $process_person_profile: false,
        $geoip_disable: true,
      };
      // A retried milestone keeps its first attempt's moment.
      const milestoneAtMs = pendingMilestone?.atMs ?? nowMs;
      if (input.event === "ade_activated") {
        properties.time_since_install_seconds = Math.max(
          0,
          Math.floor((milestoneAtMs - state.installedAtMs) / 1_000),
        );
      }
      const firstOpen = input.event === "ade_app_opened" && !state.openedSurfaces.includes(surface);
      if (firstOpen) properties.first_open = true;
      const projectId = opaqueId("project", input.projectId);
      const sessionId = opaqueId("session", input.sessionId);
      if (projectId) properties.project_id = projectId;
      if (sessionId) properties.session_id = sessionId;
      // A chat is one trace: its turns group under the same salted session id.
      if (input.event === "$ai_generation" && sessionId) properties.$ai_trace_id = sessionId;

      let timestamp: Date | undefined;
      if (input.occurredAt && input.occurredAt.length <= 64) {
        const parsed = Date.parse(input.occurredAt);
        if (Number.isFinite(parsed) && parsed <= nowMs + 60_000 && nowMs - parsed <= MAX_HISTORICAL_EVENT_AGE_MS) {
          timestamp = new Date(parsed);
        }
      }
      if (pendingMilestone) timestamp = new Date(pendingMilestone.atMs);
      const uuid = pendingMilestone?.uuid
        ?? (input.clientEventId?.length === 36 && RANDOM_UUID_VALUE.test(input.clientEventId)
          ? input.clientEventId.toLowerCase()
          : randomUUID());
      const milestoneEvent = isMilestoneEvent(input.event) ? input.event : null;
      if (milestoneEvent) state.pendingMilestones[milestoneEvent] = { uuid, atMs: milestoneAtMs };
      if (firstOpen) state.openedSurfaces.push(surface);
      if (!separateAllowance) state.quota.accepted += 1;
      state.quota.acceptedByEvent[input.event] = (state.quota.acceptedByEvent[input.event] ?? 0) + 1;
      recent.push(nowMs);
      state.quota.minuteWindows[input.event] = recent;
      if (dedupeKey) {
        state.quota.dedupe[dedupeKey] = nowMs;
        const dedupeEntries = Object.entries(state.quota.dedupe);
        if (dedupeEntries.length > DEDUPE_CACHE_LIMIT) {
          dedupeEntries
            .sort((a, b) => a[1] - b[1])
            .slice(0, dedupeEntries.length - DEDUPE_CACHE_LIMIT)
            .forEach(([key]) => delete state.quota.dedupe[key]);
        }
      }
      // Reserve quota before enqueueing. If the process crashes or disk is
      // unhealthy, ADE fails closed and may undercount rather than exceed its
      // installation-wide event ceiling.
      writeState(args.stateFilePath, state);
      try {
        posthog.capture({
          distinctId: state.identifiedUserHash ?? state.anonymousId,
          event: input.event,
          properties,
          ...(timestamp ? { timestamp } : {}),
          uuid,
        });
      } catch (error) {
        args.logger.debug("product_analytics.capture_failed", {
          event: input.event,
          errorKind: error instanceof Error ? error.name : "unknown",
        });
        if (!separateAllowance) state.quota.accepted = Math.max(0, state.quota.accepted - 1);
        const acceptedByEvent = Math.max(0, (state.quota.acceptedByEvent[input.event] ?? 1) - 1);
        if (acceptedByEvent === 0) delete state.quota.acceptedByEvent[input.event];
        else state.quota.acceptedByEvent[input.event] = acceptedByEvent;
        recent.pop();
        if (recent.length === 0) delete state.quota.minuteWindows[input.event]; else state.quota.minuteWindows[input.event] = recent;
        if (dedupeKey) delete state.quota.dedupe[dedupeKey];
        if (milestoneEvent) {
          if (pendingMilestone) state.pendingMilestones[milestoneEvent] = pendingMilestone;
          else delete state.pendingMilestones[milestoneEvent];
        }
        if (firstOpen) state.openedSurfaces = state.openedSurfaces.filter((opened) => opened !== surface);
        incrementDrop(state.quota, "transport_error");
        writeState(args.stateFilePath, state);
        return { accepted: false, reason: "transport_error" };
      }
      if (milestoneEvent) {
        // Send it now rather than in the next batch: a chat runtime can be
        // reclaimed before a batch timer fires.
        Promise.resolve().then(() => posthog.flush()).then(
          () => confirmMilestone(milestoneEvent, uuid, 0),
          () => {
            args.logger.debug("product_analytics.milestone_unconfirmed", { event: milestoneEvent });
          },
        );
      }
      return { accepted: true, reason: "accepted" };
    } catch (error) {
      args.logger.debug("product_analytics.state_failed", {
        errorKind: error instanceof Error ? error.name : "unknown",
      });
      return { accepted: false, reason: "transport_error" };
    } finally {
      release?.();
    }
  };

  const capture = (input: ProductAnalyticsCapture): ProductAnalyticsCaptureResult =>
    captureImpl(input, false);

  const captureInternal = (input: ProductAnalyticsCapture): ProductAnalyticsCaptureResult =>
    captureImpl(input, true);

  const getStatus = (): ProductAnalyticsStatus => {
    if (isLocallyOptedOut()) cancelClientForOptOut();
    if (!token || !host) {
      // Preserve the durable preference across unconfigured builds without
      // creating analytics directories/state merely to render Settings.
      if (fs.existsSync(args.stateFilePath)) {
        const persisted = readExistingState(args.stateFilePath, now());
        if (persisted) state = rollQuotaDay(persisted, now());
      }
      return {
        configured: false,
        enabled: state.enabled && !isLocallyOptedOut(),
        effective: false,
        host: host ?? "invalid",
        dailyBudget,
        acceptedToday: 0,
        droppedToday: 0,
        day: utcDay(now()),
      };
    }
    let release: (() => void) | null = null;
    try {
      release = tryAcquireStateLock(args.stateFilePath);
      if (release) {
        const nextState = loadLockedState();
        if (nextState.quota.day !== state.quota.day) writeState(args.stateFilePath, nextState);
        state = nextState;
      }
    } catch (error) {
      args.logger.debug("product_analytics.status_state_failed", {
        errorKind: error instanceof Error ? error.name : "unknown",
      });
    } finally {
      release?.();
    }
    return {
      configured: Boolean(token && host),
      enabled: state.enabled && !isLocallyOptedOut(),
      effective: effective(),
      host: host ?? "invalid",
      dailyBudget,
      acceptedToday: state.quota.accepted,
      droppedToday: state.quota.dropped,
      day: state.quota.day,
    };
  };

  const setEnabled = (enabled: boolean): ProductAnalyticsStatus => {
    const enablingAfterWithdrawal = enabled
      && (volatileOptOut || fs.existsSync(optOutMarkerPath));
    if (!enabled) {
      // Withdrawal is fail-closed before any contended state-file work. The
      // separate marker makes that boundary restart-safe even if another ADE
      // process currently owns the quota-state lock.
      let markerPersisted = false;
      try {
        fs.mkdirSync(path.dirname(optOutMarkerPath), { recursive: true, mode: 0o700 });
        writeTextAtomic(optOutMarkerPath, "disabled\n", { mode: 0o600 });
        markerPersisted = true;
      } catch (error) {
        args.logger.warn("product_analytics.opt_out_marker_write_failed", {
          errorKind: error instanceof Error ? error.name : "unknown",
        });
      }
      // Opt-out is network-silent immediately: queued events are discarded and
      // in-flight requests are aborted instead of being flushed after consent
      // has been withdrawn.
      cancelClientForOptOut(markerPersisted);
    }

    let release: (() => void) | null = null;
    let preferencePersisted = false;
    try {
      release = tryAcquireStateLock(args.stateFilePath);
      if (release) {
        state = loadLockedState();
        state = {
          ...state,
          enabled,
          enabledSinceMs: enabled
            ? (enablingAfterWithdrawal
                ? now()
                : state.enabled ? state.enabledSinceMs ?? now() : now())
            : null,
        };
        writeState(args.stateFilePath, state);
        preferencePersisted = true;
      } else {
        args.logger.warn("product_analytics.preference_write_failed", {
          errorKind: "state_lock_timeout",
        });
      }
    } catch (error) {
      args.logger.warn("product_analytics.preference_write_failed", {
        errorKind: error instanceof Error ? error.name : "unknown",
      });
    } finally {
      release?.();
    }

    if (enabled && preferencePersisted) {
      try {
        fs.rmSync(optOutMarkerPath, { force: true });
        volatileOptOut = fs.existsSync(optOutMarkerPath);
        optOutCanRecoverFromPersistedOptIn = volatileOptOut;
      } catch (error) {
        volatileOptOut = true;
        optOutCanRecoverFromPersistedOptIn = true;
        args.logger.warn("product_analytics.opt_out_marker_remove_failed", {
          errorKind: error instanceof Error ? error.name : "unknown",
        });
      }
    }
    return getStatus();
  };

  const flush = async (): Promise<boolean> => {
    if (isLocallyOptedOut()) {
      cancelClientForOptOut();
      return true;
    }
    if (!client) return true;
    try {
      await client.flush();
      return true;
    } catch (error) {
      args.logger.debug("product_analytics.flush_failed", {
        errorKind: error instanceof Error ? error.name : "unknown",
      });
      return false;
    }
  };

  const shutdown = async (): Promise<void> => {
    stopOptOutWatcher();
    const current = client;
    client = null;
    if (!current) return;
    try {
      await current.shutdown(2_000);
    } catch (error) {
      args.logger.warn("product_analytics.shutdown_failed", {
        errorKind: error instanceof Error ? error.name : "unknown",
      });
    }
  };

  return {
    capture,
    captureInternal,
    identifyAccount,
    resetAccountIdentity,
    flush,
    getStatus,
    setEnabled,
    shutdown,
    getExportConsentSince: (): string | null => {
      const status = getStatus();
      if (!status.effective || state.enabledSinceMs == null) return null;
      return new Date(state.enabledSinceMs).toISOString();
    },
    hashProjectId: (value: string) => opaqueId("project", value),
    /**
     * When this installation first ran ADE with analytics state, or null while
     * analytics is off. Read by the survey service for "days since first open".
     */
    getInstalledAtMs: (): number | null => {
      const status = getStatus();
      return status.effective ? state.installedAtMs : null;
    },
    /**
     * The id PostHog sees as `distinct_id` for anonymous events from this
     * installation. Surfaced so a diagnostic report a user files by hand can be
     * matched to the events this machine already sent; it is a random
     * per-install token, not a device or account identifier.
     *
     * Null unless events are actually being sent under it. Two reasons: until
     * something loads the persisted file this service is holding a freshly
     * minted in-memory id that no event has ever carried (a correlation id
     * that correlates to nothing), and when the user has analytics off there
     * is nothing to correlate against — putting the identifier in a report
     * they are about to paste into a public issue is the opposite of the
     * choice they made. `getStatus()` is the reader that loads durable state
     * on both the configured and unconfigured paths.
     */
    getDistinctId: (): string | null => {
      const status = getStatus();
      if (!status.effective) return null;
      return state.identifiedUserHash ?? state.anonymousId;
    },
    installationIdForTesting: () => state.installationId,
    identifiedUserHashForTesting: () => state.identifiedUserHash,
  };
}

export type ProductAnalyticsService = ReturnType<typeof createProductAnalyticsService>;

const sharedServices = new Map<string, ProductAnalyticsService>();

export function defaultProductAnalyticsStateFile(adeHome?: string): string {
  return path.join(adeHome?.trim() || process.env.ADE_HOME?.trim() || resolveDefaultAdeHome(null), "secrets", "product-analytics.json");
}

export function getSharedProductAnalyticsService(
  key: string,
  make: () => ProductAnalyticsService,
): ProductAnalyticsService {
  let service = sharedServices.get(key);
  if (!service) {
    service = make();
    sharedServices.set(key, service);
  }
  return service;
}

export function peekSharedProductAnalyticsService(key: string): ProductAnalyticsService | undefined {
  return sharedServices.get(key);
}

export async function shutdownAllSharedProductAnalyticsServices(): Promise<void> {
  const services = [...sharedServices.values()];
  sharedServices.clear();
  await Promise.allSettled(services.map((service) => service.shutdown()));
}

export function clearSharedProductAnalyticsServicesForTesting(): void {
  sharedServices.clear();
}
