import fs from "node:fs";
import { APPLE_DEVICE_ANALYTICS_OUTCOMES } from "../../../shared/types/iosSimulator";
import { ANDROID_DEVICE_ANALYTICS_OUTCOMES } from "../../../shared/types/androidEmulator";
import { CLOUD_SIGN_INS } from "../../../shared/cloudSignIns";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReleaseChannel } from "../../../shared/packageChannel";
import type { AgentChatTurnSettledEvent } from "../chat/agentChatService";
import type { AdeDb } from "../state/kvDb";
import { openFreshKvDb } from "../../../test/freshKvDb";
import { localDayKey, localDayOffset } from "../usage/localDay";
import { recordUsageInteraction } from "../usage/usageStatsStore";
import type { AdeUsageStats } from "../../../shared/types";
import {
  parseProductAnalyticsCapture,
  type ProductAnalyticsCapture,
} from "../../../shared/types/productAnalytics";
import {
  captureAgentTurnSettledAnalytics,
  captureClaudeHooksIgnoredAnalytics,
  captureClaudePluginsIgnoredAnalytics,
  captureCrossMachineMoveAnalytics,
  captureSessionMetadataRegeneratedAnalytics,
} from "./agentTurnProductAnalytics";
import {
  captureApiCredentialAnalytics,
  captureFeatureUsedAnalytics,
  capturePendingInputDismissedAnalytics,
  capturePresetAnalytics,
  providerAccountAnalyticsCapture,
  captureModelPriceAnalytics,
  captureResetCreditAnalytics,
  coarseProviderFamily,
} from "./featureProductAnalytics";
import { sanitizeProductAnalyticsProperties } from "./productAnalyticsPolicy";
import { createExceptionAnalyticsMirror } from "./exceptionProductAnalytics";
import { createSentryEventHooks, setSentryEventMirror } from "../../../shared/sentry/eventFilter";
import { reportCaptureGesture } from "./captureGestureProductAnalytics";
import {
  captureDailyUsageAnalytics,
  completedDailyUsageAnalyticsTarget,
} from "./dailyUsageAnalytics";
import {
  createProductAnalyticsService,
  type ProductAnalyticsClient,
  type ProductAnalyticsService,
} from "./productAnalyticsService";
import { createUsageProductAnalyticsExporter } from "./usageProductAnalyticsExporter";
import { machineTelemetryIdFor } from "./machineTelemetryId";
import { detectInstallSource } from "./installSource";
import {
  usageScopeSelectedCapture,
  USAGE_SCOPE_ANALYTICS_MIN_INTERVAL_MS,
} from "./usageScopeAnalytics";
import { WORK_TOOL_IDS } from "../../../shared/types/workTools";

function makeHarness(options: {
  token?: string;
  dailyBudget?: number;
  now?: () => number;
  root?: string;
  messages?: Array<Record<string, unknown>>;
  appVersion?: string;
  runtimeMode?: string;
  releaseChannel?: ReleaseChannel;
  captureClientMessage?: ProductAnalyticsClient["capture"];
  flush?: () => Promise<void>;
  machineId?: () => string | null | undefined;
} = {}) {
  const root = options.root ?? fs.mkdtempSync(path.join(os.tmpdir(), "ade-product-analytics-"));
  const messages = options.messages ?? [];
  let flushes = 0;
  let shutdowns = 0;
  const shutdownArgs: Array<[number | undefined, { flush?: boolean } | undefined]> = [];
  const client: ProductAnalyticsClient = {
    capture: options.captureClientMessage ?? ((message) => messages.push(message)),
    flush: async () => {
      flushes += 1;
      await options.flush?.();
    },
    shutdown: async (timeoutMs, shutdownOptions) => {
      shutdowns += 1;
      shutdownArgs.push([timeoutMs, shutdownOptions]);
    },
  };
  const service = createProductAnalyticsService({
    stateFilePath: path.join(root, "analytics.json"),
    logger: { debug: vi.fn(), warn: vi.fn() } as never,
    appVersion: options.appVersion ?? "1.2.3",
    runtimeMode: options.runtimeMode ?? "test_harness",
    releaseChannel: options.releaseChannel,
    projectToken: options.token ?? "phc_test_project_token",
    dailyBudget: options.dailyBudget,
    now: options.now,
    makeClient: () => client,
    machineId: options.machineId,
  });
  return {
    root,
    service,
    messages,
    get flushes() { return flushes; },
    get shutdowns() { return shutdowns; },
    shutdownArgs,
  };
}

describe("productAnalyticsService", () => {
  beforeEach(() => {
    vi.stubEnv("VITEST", "false");
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("ADE_DISABLE_PRODUCT_ANALYTICS", "0");
    vi.stubEnv("ADE_ENABLE_PRODUCT_ANALYTICS_IN_DEVELOPMENT", "1");
    // GitHub Actions sets these. The suite turns the test gate off on purpose
    // so it can watch a send; it still has to clear the CI gate.
    vi.stubEnv("CI", "");
    vi.stubEnv("GITHUB_ACTIONS", "");
    vi.stubEnv("ADE_TEMPLATE_CHECK", "");
    vi.stubEnv("ADE_DEV_BRAIN", "");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("enforces privacy boundaries for properties, identifiers, actions, and insert ids", () => {
    expect(parseProductAnalyticsCapture(null, "desktop")).toEqual({ ok: false, reason: "invalid_event" });
    expect(parseProductAnalyticsCapture({ event: "unknown" }, "desktop")).toEqual({
      ok: false,
      reason: "invalid_event",
    });
    expect(parseProductAnalyticsCapture({ event: "ade_app_opened", surface: "unknown" })).toEqual({
      ok: false,
      reason: "invalid_surface",
    });
    // Older clients still name the command line `tui`.
    expect(parseProductAnalyticsCapture({ event: "ade_app_opened", surface: "tui" })).toMatchObject({
      ok: true,
      value: { surface: "cli" },
    });
    // This case is a non-development send. The suite's default `NODE_ENV` is
    // development, and that now marks the event internal.
    vi.stubEnv("NODE_ENV", "production");
    const harness = makeHarness();
    const result = harness.service.capture({
      event: "ade_feature_used",
      surface: "desktop",
      projectId: "/Users/alice/secret-project",
      sessionId: "chat-private-id",
      clientEventId: "11111111-1111-4111-8111-111111111111",
      properties: {
        feature: "Work",
        action: "work.startCliSession",
        outcome: "success",
        prompt: "never send this",
        path: "/Users/alice/secret.ts",
      },
    });

    expect(result).toEqual({ accepted: true, reason: "accepted" });
    expect(harness.messages).toHaveLength(1);
    const message = harness.messages[0] as { distinctId: string; uuid: string; properties: Record<string, unknown> };
    expect(message.distinctId).toMatch(/^ade_[0-9a-f]{32}$/);
    expect(message.uuid).toBe("11111111-1111-4111-8111-111111111111");
    expect(message.properties).toMatchObject({
      surface: "desktop",
      client: "desktop",
      interactive: true,
      is_internal: false,
      feature: "work",
      action: "work.startCliSession",
      outcome: "success",
      app_version: "1.2.3",
      runtime_mode: "test_harness",
      $process_person_profile: false,
      $geoip_disable: true,
    });
    expect(message.properties.project_id).toMatch(/^[0-9a-f]{24}$/);
    expect(message.properties.session_id).toMatch(/^[0-9a-f]{24}$/);
    expect(message.properties).not.toHaveProperty("prompt");
    expect(message.properties).not.toHaveProperty("path");
    expect(JSON.stringify(message)).not.toContain("secret-project");
    expect(fs.readFileSync(path.join(harness.root, "analytics.json"), "utf8")).not.toContain("secret-project");

    expect(harness.service.capture({
      event: "ade_feature_used",
      surface: "api",
      clientEventId: "11111111-2222-1333-8444-555555555555",
      properties: { feature: "chat", action: "chat.send", outcome: "success" },
    })).toEqual({ accepted: true, reason: "accepted" });
    const regenerated = harness.messages[1] as { uuid: string };
    expect(regenerated.uuid).not.toBe("11111111-2222-1333-8444-555555555555");
    expect(regenerated.uuid).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(harness.service.capture({
      event: "ade_feature_used",
      surface: "desktop",
      properties: {
        feature: "attention",
        action: "header_opened",
        outcome: "opened",
        source: "renderer_route",
        machine_name: "Private MacBook",
      },
    })).toEqual({ accepted: true, reason: "accepted" });
    expect(harness.messages[2]?.properties).toMatchObject({
      feature: "attention",
      action: "header_opened",
      outcome: "opened",
      source: "renderer_route",
    });
    expect(harness.messages[2]?.properties).not.toHaveProperty("machine_name");
    fs.rmSync(harness.root, { recursive: true, force: true });
  });

  it.each(["project_data_restore", "project_data_start_fresh", "project_move", "project_health_fix"])("accepts the project storage %s fact with only its coarse fields", (action) => {
    const harness = makeHarness();
    expect(harness.service.capture({
      event: "ade_feature_used",
      surface: "desktop",
      properties: { feature: "storage_doctor", action, outcome: "completed", root_path: "/Users/someone/project" },
      projectId: null,
      dedupeKey: `${action}:completed`,
      minimumIntervalMs: 60 * 60 * 1_000,
    })).toEqual({ accepted: true, reason: "accepted" });
    expect(harness.messages[0]?.properties).toMatchObject({ feature: "storage_doctor", action, outcome: "completed" });
    expect(harness.messages[0]?.properties).not.toHaveProperty("root_path");
  });

  it("accepts the connections brain_repair fact and strips anything beyond the coarse enums", () => {
    const harness = makeHarness();
    expect(harness.service.capture({
      event: "ade_feature_used",
      surface: "desktop",
      properties: {
        feature: "connections",
        action: "brain_repair",
        outcome: "failed",
        error_text: "ENOENT /Users/someone/.ade/secrets/credentials.json.enc",
      },
      dedupeKey: "brain_repair:failed",
      minimumIntervalMs: 60 * 60 * 1_000,
    })).toEqual({ accepted: true, reason: "accepted" });
    expect(harness.messages[0]?.properties).toMatchObject({
      feature: "connections",
      action: "brain_repair",
      outcome: "failed",
    });
    expect(harness.messages[0]?.properties).not.toHaveProperty("error_text");
    // Same dedupe key inside the interval: dropped, so a click-loop is bounded.
    expect(harness.service.capture({
      event: "ade_feature_used",
      surface: "desktop",
      properties: { feature: "connections", action: "brain_repair", outcome: "failed" },
      dedupeKey: "brain_repair:failed",
      minimumIntervalMs: 60 * 60 * 1_000,
    })).toEqual({ accepted: false, reason: "duplicate" });
    // The credential-store repair's third outcome. It has to survive the
    // sanitizer as itself: silently normalizing "we could not open your
    // session" into `completed` is the one answer this event must not give.
    expect(harness.service.capture({
      event: "ade_feature_used",
      surface: "desktop",
      properties: { feature: "connections", action: "brain_repair", outcome: "sign_in_required" },
      dedupeKey: "brain_repair:sign_in_required",
      minimumIntervalMs: 60 * 60 * 1_000,
    })).toEqual({ accepted: true, reason: "accepted" });
    expect(harness.messages.at(-1)?.properties).toMatchObject({
      feature: "connections",
      action: "brain_repair",
      outcome: "sign_in_required",
    });
    fs.rmSync(harness.root, { recursive: true, force: true });
  });

  it.each(["completed", "rejected", "failed"])("accepts the connections background_service_stop fact (%s) with only the coarse enums", (outcome) => {
    const harness = makeHarness();
    expect(harness.service.capture({
      event: "ade_feature_used",
      surface: "desktop",
      properties: {
        feature: "connections",
        action: "background_service_stop",
        outcome,
        error_text: "launchctl bootout failed for /Users/someone/Library/LaunchAgents",
      },
      projectId: null,
      dedupeKey: `background_service_stop:${outcome}`,
      minimumIntervalMs: 60 * 60 * 1_000,
    })).toEqual({ accepted: true, reason: "accepted" });
    expect(harness.messages[0]?.properties).toMatchObject({
      feature: "connections",
      action: "background_service_stop",
      outcome,
    });
    expect(harness.messages[0]?.properties).not.toHaveProperty("error_text");
    fs.rmSync(harness.root, { recursive: true, force: true });
  });

  it("accepts the connections machine_reconnect fact with only the coarse enums", () => {
    const harness = makeHarness();
    // A "Reconnect this computer" click that worked. The extra keys are exactly
    // what the repair result carries locally and must never cross the boundary.
    expect(harness.service.capture({
      event: "ade_feature_used",
      surface: "desktop",
      properties: {
        feature: "connections",
        action: "machine_reconnect",
        outcome: "completed",
        // Deliberately low-entropy placeholders. The assertion below is that
        // the policy strips these keys entirely, so the values carry no
        // meaning — and a realistic-looking one only trips the secret scanner
        // on a test that exists to prove nothing leaks.
        machine_key: "not-a-real-machine-key",
        machine_name: "Example MacBook",
        account_id: "not-a-real-account-id",
        reason: "sign in again on this computer",
        error_text: "http 403 pairing_authentication_required",
      },
      projectId: null,
      dedupeKey: "machine_reconnect:completed",
      minimumIntervalMs: 60 * 60 * 1_000,
    })).toEqual({ accepted: true, reason: "accepted" });
    expect(harness.messages[0]?.properties).toMatchObject({
      feature: "connections",
      action: "machine_reconnect",
      outcome: "completed",
    });
    for (const forbidden of ["machine_key", "machine_name", "account_id", "reason", "error_text"]) {
      expect(harness.messages[0]?.properties).not.toHaveProperty(forbidden);
    }
    expect(JSON.stringify(harness.messages[0])).not.toContain("MacBook");

    // Second click inside the hour on the same outcome: dropped, so a
    // click-loop cannot spend the daily budget.
    expect(harness.service.capture({
      event: "ade_feature_used",
      surface: "desktop",
      properties: { feature: "connections", action: "machine_reconnect", outcome: "completed" },
      projectId: null,
      dedupeKey: "machine_reconnect:completed",
      minimumIntervalMs: 60 * 60 * 1_000,
    })).toEqual({ accepted: false, reason: "duplicate" });

    // The other coarse outcome is an allowlisted value on its own key, so a
    // refusal is still reportable inside the same hour.
    expect(harness.service.capture({
      event: "ade_feature_used",
      surface: "desktop",
      properties: { feature: "connections", action: "machine_reconnect", outcome: "failed" },
      projectId: null,
      dedupeKey: "machine_reconnect:failed",
      minimumIntervalMs: 60 * 60 * 1_000,
    })).toEqual({ accepted: true, reason: "accepted" });
    expect(harness.messages[1]?.properties).toMatchObject({
      feature: "connections",
      action: "machine_reconnect",
      outcome: "failed",
    });

    // An outcome outside the closed set is dropped rather than widening it.
    expect(harness.service.capture({
      event: "ade_feature_used",
      surface: "desktop",
      properties: { feature: "connections", action: "machine_reconnect", outcome: "reauth_required" },
      projectId: null,
      dedupeKey: "machine_reconnect:reauth_required",
      minimumIntervalMs: 60 * 60 * 1_000,
    })).toEqual({ accepted: true, reason: "accepted" });
    expect(harness.messages[2]?.properties).not.toHaveProperty("outcome");
    fs.rmSync(harness.root, { recursive: true, force: true });
  });

  it("accepts the chat mention_expanded fact and bounds a mention-heavy day by dedupe", () => {
    const harness = makeHarness();
    expect(harness.service.captureInternal({
      event: "ade_feature_used",
      surface: "api",
      properties: {
        feature: "chat",
        action: "mention_expanded",
        outcome: "completed",
        source: "runtime",
        mention_titles: "Fix login lane, sync debugging chat",
      },
      dedupeKey: "chat_mention_expanded",
      minimumIntervalMs: 60 * 60_000,
    })).toEqual({ accepted: true, reason: "accepted" });
    expect(harness.messages[0]?.properties).toMatchObject({
      feature: "chat",
      action: "mention_expanded",
      outcome: "completed",
      source: "runtime",
    });
    // Entity titles are user text; the sanitizer must strip the unknown key.
    expect(harness.messages[0]?.properties).not.toHaveProperty("mention_titles");
    // Second mention-send inside the hour: dropped, so a mention-heavy session
    // costs at most one accepted event per hour.
    expect(harness.service.captureInternal({
      event: "ade_feature_used",
      surface: "api",
      properties: { feature: "chat", action: "mention_expanded", outcome: "completed", source: "runtime" },
      dedupeKey: "chat_mention_expanded",
      minimumIntervalMs: 60 * 60_000,
    })).toEqual({ accepted: false, reason: "duplicate" });
    fs.rmSync(harness.root, { recursive: true, force: true });
  });

  it.each([
    {
      action: "hooks_ignored",
      capture: captureClaudeHooksIgnoredAnalytics,
      extraKey: "hook_name",
      extraValue: "PreToolUse",
    },
    {
      action: "plugins_ignored",
      capture: captureClaudePluginsIgnoredAnalytics,
      extraKey: "plugin_name",
      extraValue: "ade-skills",
    },
  ])("accepts the chat $action fact and bounds repeats by session dedupe", ({ action, capture, extraKey, extraValue }) => {
    const captures: ProductAnalyticsCapture[] = [];
    const analytics = settledAnalytics(captures);

    capture({
      analytics,
      projectId: "project-1",
      event: { sessionId: "session-1" },
    });

    expect(captures).toEqual([{
      event: "ade_feature_used",
      surface: "api",
      projectId: "project-1",
      sessionId: "session-1",
      dedupeKey: `chat_${action}:session-1`,
      minimumIntervalMs: 60 * 60_000,
      properties: {
        feature: "chat",
        action,
        outcome: "failed",
        provider: "claude",
        source: "runtime",
      },
    }]);

    expect(sanitizeProductAnalyticsProperties("ade_feature_used", {
      feature: "chat",
      action,
      outcome: "failed",
      provider: "claude",
      source: "runtime",
      [extraKey]: extraValue,
    })).toEqual({
      feature: "chat",
      action,
      outcome: "failed",
      provider: "claude",
      source: "runtime",
    });

    const harness = makeHarness();
    expect(harness.service.captureInternal({
      event: "ade_feature_used",
      surface: "api",
      projectId: "project-1",
      sessionId: "session-1",
      properties: {
        feature: "chat",
        action,
        outcome: "failed",
        provider: "claude",
        source: "runtime",
      },
      dedupeKey: `chat_${action}:session-1`,
      minimumIntervalMs: 60 * 60_000,
    })).toEqual({ accepted: true, reason: "accepted" });
    expect(harness.service.captureInternal({
      event: "ade_feature_used",
      surface: "api",
      projectId: "project-1",
      sessionId: "session-1",
      properties: {
        feature: "chat",
        action,
        outcome: "failed",
        provider: "claude",
        source: "runtime",
      },
      dedupeKey: `chat_${action}:session-1`,
      minimumIntervalMs: 60 * 60_000,
    })).toEqual({ accepted: false, reason: "duplicate" });
    fs.rmSync(harness.root, { recursive: true, force: true });
  });

  it("records how a cross-machine move ended once per move and outcome, with no ids", () => {
    const harness = makeHarness();
    const move = (outcome: "continued" | "failed" | "cancelled" | "unknown", handoffId = "handoff-7c1e9a") =>
      captureCrossMachineMoveAnalytics({
        analytics: harness.service,
        projectId: "/Users/ada/secret-repo",
        event: { handoffId, outcome },
      });

    for (const outcome of ["continued", "failed", "cancelled", "unknown"] as const) move(outcome);
    // A retried move that ends `unknown` again within the hour is the same fact.
    move("unknown");
    // Another move with the same outcome is a new fact.
    move("unknown", "handoff-55d0b2");

    const moves = harness.messages
      .map((message) => (message as { properties: Record<string, unknown> }).properties)
      .filter((properties) => properties.action === "cross_machine_move");
    expect(moves.map((properties) => properties.outcome))
      .toEqual(["continued", "failed", "cancelled", "unknown", "unknown"]);
    for (const properties of moves) {
      expect(properties).toMatchObject({ feature: "chat", source: "runtime" });
      expect(properties).not.toHaveProperty("session_id");
    }
    // The handoff id only keys the local dedupe; the project path is hashed.
    const sent = JSON.stringify(harness.messages);
    expect(sent).not.toContain("handoff-7c1e9a");
    expect(sent).not.toContain("handoff-55d0b2");
    expect(sent).not.toContain("secret-repo");

    // An outcome outside the closed set is dropped, and the machine, the reason
    // and the chats on either side can't ride along.
    expect(sanitizeProductAnalyticsProperties("ade_feature_used", {
      feature: "chat",
      action: "cross_machine_move",
      outcome: "landed",
      source: "runtime",
      machine_name: "Mac mini",
      target_machine: "Mac mini",
      reason: "ADE lost the answer from Mac mini.",
      target_session_id: "chat-9f2a",
      handoff_id: "handoff-7c1e9a",
    })).toEqual({ feature: "chat", action: "cross_machine_move", source: "runtime" });
    fs.rmSync(harness.root, { recursive: true, force: true });
  });

  it("records metadata regeneration as a coarse chat fact, an hour apart per mode", () => {
    const captures: ProductAnalyticsCapture[] = [];
    const analytics = settledAnalytics(captures);

    captureSessionMetadataRegeneratedAnalytics({
      analytics,
      projectId: "project-1",
      event: { sessionId: "session-1", outcome: "completed", automatic: true },
    });
    captureSessionMetadataRegeneratedAnalytics({
      analytics,
      projectId: "project-1",
      event: { sessionId: "session-1", outcome: "completed", automatic: false },
    });

    expect(captures.map((capture) => capture.properties?.mode)).toEqual(["automatic", "manual"]);
    expect(captures[0]).toMatchObject({
      event: "ade_feature_used",
      surface: "api",
      projectId: "project-1",
      sessionId: "session-1",
      minimumIntervalMs: 60 * 60_000,
      properties: {
        feature: "chat",
        action: "metadata_regenerated",
        outcome: "completed",
        source: "runtime",
      },
    });
    // A refresh ADE ran after a turn must not hide one a person asked for.
    expect(captures[0]?.dedupeKey).toBeTruthy();
    expect(captures[1]?.dedupeKey).not.toBe(captures[0]?.dedupeKey);

    expect(sanitizeProductAnalyticsProperties("ade_feature_used", {
      feature: "chat",
      action: "metadata_regenerated",
      outcome: "partial",
      source: "runtime",
      generated_title: "Refresh the user's chat",
      lane_name: "A private lane",
      status_line: "Contains user text",
    })).toEqual({
      feature: "chat",
      action: "metadata_regenerated",
      outcome: "partial",
      source: "runtime",
    });
  });

  it("accepts one usage scope fact per scope per day and strips everything but the scope", () => {
    let nowMs = Date.parse("2026-08-09T09:00:00.000Z");
    const harness = makeHarness({ now: () => nowMs });

    // The account-scope read carries a machine list, machine keys, a project
    // path and token totals locally. None of that may cross the boundary: the
    // capture is built by `usageScopeSelectedCapture`, and everything below is
    // what a careless caller would bolt on.
    expect(harness.service.capture({
      ...usageScopeSelectedCapture("account"),
      properties: {
        ...usageScopeSelectedCapture("account").properties,
        machine_count: 4,
        machine_key: "not-a-real-machine-key",
        project_path: "/Users/alice/secret-project",
        total_tokens: 918_233,
      },
    })).toEqual({ accepted: true, reason: "accepted" });
    expect(harness.messages[0]?.properties).toMatchObject({
      feature: "usage",
      action: "scope_selected",
      outcome: "account",
    });
    for (const forbidden of ["machine_count", "machine_key", "project_path", "total_tokens"]) {
      expect(harness.messages[0]?.properties).not.toHaveProperty(forbidden);
    }
    expect(JSON.stringify(harness.messages[0])).not.toContain("secret-project");

    // The Usage page re-reads on every `usage.onUpdate`. A hundred of those
    // must cost nothing, or this becomes a per-poll event.
    for (let read = 0; read < 100; read += 1) {
      nowMs += 60_000;
      expect(harness.service.capture(usageScopeSelectedCapture("account")))
        .toEqual({ accepted: false, reason: "duplicate" });
    }
    expect(harness.messages).toHaveLength(1);

    // The other two scopes are separate facts, so switching the control still
    // reports — three accepted events per installation per UTC day, total.
    expect(harness.service.capture(usageScopeSelectedCapture("machine")))
      .toEqual({ accepted: true, reason: "accepted" });
    expect(harness.service.capture(usageScopeSelectedCapture("project")))
      .toEqual({ accepted: true, reason: "accepted" });
    expect(harness.messages.map((message) => (message.properties as Record<string, unknown>).outcome))
      .toEqual(["account", "machine", "project"]);

    // A day later the same scope is news again.
    nowMs += 24 * 60 * 60 * 1_000;
    expect(harness.service.capture(usageScopeSelectedCapture("account")))
      .toEqual({ accepted: true, reason: "accepted" });

    // A scope outside the closed set is dropped rather than widening it: the
    // event still lands, but with no `outcome` at all.
    expect(harness.service.capture({
      event: "ade_feature_used",
      surface: "desktop",
      properties: { feature: "usage", action: "scope_selected", outcome: "everything" },
      projectId: null,
      dedupeKey: "usage_scope:everything",
      minimumIntervalMs: USAGE_SCOPE_ANALYTICS_MIN_INTERVAL_MS,
    })).toEqual({ accepted: true, reason: "accepted" });
    expect(harness.messages.at(-1)?.properties).not.toHaveProperty("outcome");

    // The local fingerprint is never transmitted, hashed or otherwise.
    expect(JSON.stringify(harness.messages)).not.toContain("usage_scope:");
    fs.rmSync(harness.root, { recursive: true, force: true });
  });

  it("accepts only coarse transactional update telemetry properties", () => {
    const harness = makeHarness();

    expect(harness.service.captureInternal({
      event: "ade_update_install_aborted",
      surface: "desktop",
      properties: { reason: "prepare_failed", error: "private runtime message" },
    })).toEqual({ accepted: true, reason: "accepted" });
    expect(harness.service.captureInternal({
      event: "ade_update_quit_escalated",
      surface: "desktop",
      properties: { blocked_ms: 10_000, blocked_phase: "private phase detail" },
    })).toEqual({ accepted: true, reason: "accepted" });
    expect(harness.service.captureInternal({
      event: "ade_update_auto_applied",
      surface: "desktop",
    })).toEqual({ accepted: true, reason: "accepted" });
    expect(harness.service.captureInternal({
      event: "ade_update_auto_apply_cancelled",
      surface: "desktop",
    })).toEqual({ accepted: true, reason: "accepted" });
    expect(harness.service.captureInternal({
      event: "ade_feature_used",
      surface: "desktop",
      properties: {
        feature: "updates",
        action: "preferences_changed",
        mode: "automatic",
        outcome: "idle_only",
        preference_payload: "private detail",
      },
    })).toEqual({ accepted: true, reason: "accepted" });

    expect(harness.messages.map((message) => message.event)).toEqual([
      "ade_update_install_aborted",
      "ade_update_quit_escalated",
      "ade_update_auto_applied",
      "ade_update_auto_apply_cancelled",
      "ade_feature_used",
    ]);
    expect(harness.messages[0]?.properties).toMatchObject({ reason: "prepare_failed" });
    expect(harness.messages[1]?.properties).toMatchObject({ blocked_ms: 10_000 });
    expect(harness.messages[4]?.properties).toMatchObject({
      feature: "updates",
      action: "preferences_changed",
      mode: "automatic",
      outcome: "idle_only",
    });
    expect(JSON.stringify(harness.messages)).not.toContain("private");
  });

  it.each([
    { action: "capture_gesture", surface: "desktop", outcomes: ["delivered", "failed", "too_large"] },
    { action: "cto_home_move", surface: "api", outcomes: ["completed", "kept", "failed"] },
    { action: "cto_message_reaction", surface: "api", outcomes: ["completed"] },
    { action: "cto_stall_nudge", surface: "api", outcomes: ["completed", "failed"] },
    { action: "cto_need", surface: "api", outcomes: ["started"] },
    { action: "cto_learned", surface: "api", outcomes: ["completed"] },
    { action: "cto_learned_undo", surface: "api", outcomes: ["completed"] },
    { action: "cto_work_auto_closed", surface: "api", outcomes: ["completed"] },
    { action: "scout_hosted", surface: "api", outcomes: ["started"] },
    { action: "scout_ask", surface: "api", outcomes: ["completed"] },
  ] as const)("accepts the CTO's $action outcomes and nothing private beside them", ({ action, surface, outcomes }) => {
    const harness = makeHarness();

    for (const outcome of outcomes) {
      harness.service.captureInternal({
        event: "ade_feature_used",
        surface,
        properties: {
          feature: "cto",
          action,
          outcome,
          window_title: "Bank of Somewhere — Statement",
        },
        dedupeKey: `${action}:${outcome}`,
      });
    }

    expect(harness.messages.map((message) => (message.properties as { outcome?: string } | undefined)?.outcome))
      .toEqual([...outcomes]);
    expect(harness.messages.map((message) => (message.properties as { action?: string } | undefined)?.action))
      .toEqual(outcomes.map(() => action));
    expect(JSON.stringify(harness.messages)).not.toContain("Bank of Somewhere");
  });

  it("accepts a failed update transaction as a coarse step name and dedupes it per hour", () => {
    const harness = makeHarness();

    expect(harness.service.captureInternal({
      event: "ade_feature_used",
      surface: "desktop",
      properties: {
        feature: "updates",
        action: "transaction_failed",
        outcome: "health",
        // None of these may cross the boundary.
        failure_message: "Updated the app, but the background service isn't answering",
        version: "1.2.55",
        app_path: "/Applications/ADE.app",
      },
      dedupeKey: "update_transaction_failed:health",
      minimumIntervalMs: 60 * 60_000,
    })).toEqual({ accepted: true, reason: "accepted" });
    expect(harness.messages[0]?.properties).toMatchObject({
      feature: "updates",
      action: "transaction_failed",
      outcome: "health",
    });
    for (const key of ["failure_message", "version", "app_path"]) {
      expect(harness.messages[0]?.properties).not.toHaveProperty(key);
    }
    expect(JSON.stringify(harness.messages)).not.toContain("Applications");

    // A relaunch loop on the same failing step costs one accepted event an hour.
    expect(harness.service.captureInternal({
      event: "ade_feature_used",
      surface: "desktop",
      properties: { feature: "updates", action: "transaction_failed", outcome: "health" },
      dedupeKey: "update_transaction_failed:health",
      minimumIntervalMs: 60 * 60_000,
    })).toEqual({ accepted: false, reason: "duplicate" });

    // A different failing step is a different product fact and still reports.
    expect(harness.service.captureInternal({
      event: "ade_feature_used",
      surface: "desktop",
      properties: { feature: "updates", action: "transaction_failed", outcome: "service" },
      dedupeKey: "update_transaction_failed:service",
      minimumIntervalMs: 60 * 60_000,
    })).toEqual({ accepted: true, reason: "accepted" });

    // An arbitrary step name cannot invent an outcome value.
    expect(harness.service.captureInternal({
      event: "ade_feature_used",
      surface: "desktop",
      properties: { feature: "updates", action: "transaction_failed", outcome: "brain_pid_4213" },
    })).toEqual({ accepted: true, reason: "accepted" });
    expect(harness.messages[2]?.properties).not.toHaveProperty("outcome");

    fs.rmSync(harness.root, { recursive: true, force: true });
  });

  it("accepts the storage-doctor maintenance event with numeric aggregates and coarse outcome", () => {
    const harness = makeHarness();
    const result = harness.service.capture({
      event: "ade_feature_used",
      surface: "desktop",
      properties: {
        feature: "storage_doctor",
        action: "maintenance_run",
        outcome: "partial",
        bytes_freed: 481_000_000,
        files_compressed: 62,
        secret_path: "/Users/alice/secret-project/.ade",
      },
    });

    expect(result).toEqual({ accepted: true, reason: "accepted" });
    const message = harness.messages[0] as { properties: Record<string, unknown> };
    expect(message.properties).toMatchObject({
      feature: "storage_doctor",
      action: "maintenance_run",
      outcome: "partial",
      bytes_freed: 481_000_000,
      files_compressed: 62,
    });
    // Non-allowlisted keys never cross the sanitizer.
    expect(message.properties).not.toHaveProperty("secret_path");
    expect(JSON.stringify(message)).not.toContain("secret-project");
    fs.rmSync(harness.root, { recursive: true, force: true });
  });

  it("accepts only coarse reliability telemetry properties", () => {
    const harness = makeHarness();

    expect(harness.service.captureInternal({
      event: "ade_brain_recovered",
      surface: "api",
      properties: {
        blocked_ms: 125_000,
        last_command: "sync.refresh",
        payload: "/Users/alice/private-project",
      },
    })).toEqual({ accepted: true, reason: "accepted" });
    expect(harness.service.captureInternal({
      event: "ade_publish_failing",
      surface: "api",
      properties: {
        failing_minutes: 3,
        leg: "token",
        code: "token_timeout",
        cause: "token_refresh_failed",
        endpoint: "https://private.example.test",
      },
    })).toEqual({ accepted: true, reason: "accepted" });
    // A cause outside the closed set is dropped rather than widening the event
    // into free text. It has an identifier shape on purpose, so only the value
    // allowlist can drop it.
    expect(harness.service.captureInternal({
      event: "ade_publish_failing",
      surface: "api",
      properties: {
        failing_minutes: 4,
        leg: "token",
        code: "token_unreadable",
        cause: "token_refresh_failed_v2",
      },
    })).toEqual({ accepted: true, reason: "accepted" });

    expect(harness.messages).toHaveLength(3);
    expect(harness.messages[0]?.properties).toMatchObject({
      blocked_ms: 125_000,
      last_command: "sync.refresh",
    });
    expect(harness.messages[1]?.properties).toMatchObject({
      failing_minutes: 3,
      leg: "token",
      code: "token_timeout",
      cause: "token_refresh_failed",
    });
    expect(harness.messages[2]?.properties).toMatchObject({
      failing_minutes: 4,
      leg: "token",
      code: "token_unreadable",
    });
    expect(harness.messages[2]?.properties).not.toHaveProperty("cause");
    expect(JSON.stringify(harness.messages)).not.toContain("private");
    fs.rmSync(harness.root, { recursive: true, force: true });
  });

  it("reports a failed brain action as a domain and a code, never as a message", () => {
    const harness = makeHarness();

    // What the local-runtime callAction error path has in scope: the domain the
    // renderer asked for, the structured code the brain attached, and the raw
    // message — which is the one thing that must not cross the boundary.
    expect(harness.service.captureInternal({
      event: "ade_brain_action_failed",
      surface: "desktop",
      properties: {
        action_domain: "lane",
        error_code: "storage_read_failed",
        message: "storage_read_failed: could not read /Users/alice/secret-project/.ade/ade.db",
        error_message: "EACCES: permission denied, open '/Users/alice/secret-project/.ade/ade.db'",
        root_path: "/Users/alice/secret-project",
        action: "lanes.create",
      },
      dedupeKey: "brain-action-failed:lane:storage_read_failed",
      minimumIntervalMs: 60 * 60 * 1_000,
    })).toEqual({ accepted: true, reason: "accepted" });

    expect(harness.messages).toHaveLength(1);
    expect(harness.messages[0]?.properties).toMatchObject({
      action_domain: "lane",
      error_code: "storage_read_failed",
    });
    for (const forbidden of ["message", "error_message", "root_path", "action"]) {
      expect(harness.messages[0]?.properties).not.toHaveProperty(forbidden);
    }
    expect(JSON.stringify(harness.messages)).not.toContain("secret-project");
    expect(JSON.stringify(harness.messages)).not.toContain("alice");

    // The loop that produced no telemetry last time: the same failure, again and
    // again. One accepted event per domain+code per hour, not thousands.
    for (let attempt = 0; attempt < 50; attempt += 1) {
      expect(harness.service.captureInternal({
        event: "ade_brain_action_failed",
        surface: "desktop",
        properties: { action_domain: "lane", error_code: "storage_read_failed" },
        dedupeKey: "brain-action-failed:lane:storage_read_failed",
        minimumIntervalMs: 60 * 60 * 1_000,
      })).toEqual({ accepted: false, reason: "duplicate" });
    }
    expect(harness.messages).toHaveLength(1);

    // A different code inside the same hour is a different fact and still lands.
    expect(harness.service.captureInternal({
      event: "ade_brain_action_failed",
      surface: "desktop",
      properties: { action_domain: "lane", error_code: "ipc_timeout" },
      dedupeKey: "brain-action-failed:lane:ipc_timeout",
      minimumIntervalMs: 60 * 60 * 1_000,
    })).toEqual({ accepted: true, reason: "accepted" });
    expect(harness.messages[1]?.properties).toMatchObject({
      action_domain: "lane",
      error_code: "ipc_timeout",
    });
    fs.rmSync(harness.root, { recursive: true, force: true });
  });

  it("drops a brain-action domain or code that is not a closed value", () => {
    // Each of these is an accepted event with a stripped property, and the
    // event's per-minute ceiling is 3 — so the clock advances past the window
    // between captures rather than the test asserting on a rate-limited drop.
    let clock = Date.parse("2026-08-18T12:00:00.000Z");
    const harness = makeHarness({ now: () => clock });
    const capture = (properties: Record<string, string>, dedupeKey: string) => {
      clock += 61_000;
      expect(harness.service.captureInternal({
        event: "ade_brain_action_failed",
        surface: "desktop",
        properties,
        dedupeKey,
      })).toEqual({ accepted: true, reason: "accepted" });
      return harness.messages.at(-1)?.properties as Record<string, unknown>;
    };

    // A domain outside the registry's closed list is dropped, not widened.
    expect(capture({ action_domain: "/Users/alice/secret", error_code: "not_found" }, "d1"))
      .not.toHaveProperty("action_domain");

    // The one registry domain that is not a plain identifier still survives, so
    // the allowlist is a real mirror of the registry and not a rounded-off copy.
    expect(capture({ action_domain: "external-sessions", error_code: "not_found" }, "d2"))
      .toMatchObject({ action_domain: "external-sessions" });

    // An error "code" that is really a sentence, a path, a URL, or an address
    // fails the identifier shape and never reaches PostHog. Each of these is
    // something `parseCodedErrorMessage` could conceivably hand back if the
    // caller stopped extracting the code and passed the message instead.
    // A hyphenated code is real (`cto-identity-invalid`) and must survive.
    expect(capture({ action_domain: "chat", error_code: "cto-identity-invalid" }, "d3"))
      .toMatchObject({ error_code: "cto-identity-invalid" });

    for (const [index, leaked] of [
      "could not open the project data store",
      "/Users/alice/secret-project/.ade/ade.db",
      "https://directory.example.test/account/machines",
      "ada@example.com",
      "alice-macbook.local",
    ].entries()) {
      expect(capture({ action_domain: "file", error_code: leaked }, `leak-${index}`))
        .not.toHaveProperty("error_code");
    }

    // `brain_frame` is the brain's own `function:line`, kept as written (case
    // and all); a frame that carries a path, a file name or a sentence is dropped.
    expect(capture({ action_domain: "diff", error_code: "rpc_tool_failed", brain_frame: "Object.getChanges:470" }, "f1"))
      .toMatchObject({ brain_frame: "Object.getChanges:470" });
    expect(capture({ action_domain: "diff", error_code: "rpc_tool_failed", brain_frame: "<anonymous>:88" }, "f2"))
      .toMatchObject({ brain_frame: "<anonymous>:88" });
    for (const [index, leaked] of [
      "/Users/alice/secret-project/src/index.ts:12",
      "getChanges (/Users/alice/secret-project/app.js:12:3)",
      "C:\\Users\\alice\\app.js:12",
      "could not read the file:12",
      "getChanges",
    ].entries()) {
      expect(capture({ action_domain: "diff", error_code: "rpc_tool_failed", brain_frame: leaked }, `frame-${index}`))
        .not.toHaveProperty("brain_frame");
    }
    expect(JSON.stringify(harness.messages)).not.toContain("alice");
    expect(JSON.stringify(harness.messages)).not.toContain("example.com");
    fs.rmSync(harness.root, { recursive: true, force: true });
  });

  it("reports machine membership changes as coarse connections facts", () => {
    const harness = makeHarness();

    // Removing a computer from the account. The roster row this came from has
    // the machine's key and display name in it; neither is a product fact.
    expect(harness.service.capture({
      event: "ade_feature_used",
      surface: "desktop",
      properties: {
        feature: "connections",
        action: "machine_removed",
        outcome: "completed",
        machine_key: "not-a-real-machine-key",
        machine_name: "Example MacBook",
      },
      projectId: null,
      dedupeKey: "machine_removed:completed",
      minimumIntervalMs: 60 * 60 * 1_000,
    })).toEqual({ accepted: true, reason: "accepted" });
    expect(harness.messages[0]?.properties).toMatchObject({
      feature: "connections",
      action: "machine_removed",
      outcome: "completed",
    });
    expect(JSON.stringify(harness.messages[0])).not.toContain("MacBook");

    // The directory refusing to take this computer back. `refusal_code` is the
    // whole point of the event; the brain's sentence explaining it is not.
    expect(harness.service.capture({
      event: "ade_feature_used",
      surface: "desktop",
      properties: {
        feature: "connections",
        action: "machine_register_refused",
        outcome: "failed",
        refusal_code: "machine_revoked",
        reason: "This machine was removed from your ADE account.",
      },
      projectId: null,
      dedupeKey: "machine_register_refused:machine_revoked",
      minimumIntervalMs: 60 * 60 * 1_000,
    })).toEqual({ accepted: true, reason: "accepted" });
    expect(harness.messages[1]?.properties).toMatchObject({
      feature: "connections",
      action: "machine_register_refused",
      outcome: "failed",
      refusal_code: "machine_revoked",
    });
    expect(harness.messages[1]?.properties).not.toHaveProperty("reason");

    // A poll loop against a machine that stays refused cannot spend the budget.
    expect(harness.service.capture({
      event: "ade_feature_used",
      surface: "desktop",
      properties: {
        feature: "connections",
        action: "machine_register_refused",
        outcome: "failed",
        refusal_code: "machine_revoked",
      },
      projectId: null,
      dedupeKey: "machine_register_refused:machine_revoked",
      minimumIntervalMs: 60 * 60 * 1_000,
    })).toEqual({ accepted: false, reason: "duplicate" });

    // A refusal code outside the closed set is dropped rather than widening it,
    // so a directory that starts naming refusals differently cannot turn this
    // key into free text.
    expect(harness.service.capture({
      event: "ade_feature_used",
      surface: "desktop",
      properties: {
        feature: "connections",
        action: "machine_register_refused",
        outcome: "failed",
        refusal_code: "http 403 from https://directory.example.test",
      },
      projectId: null,
      dedupeKey: "machine_register_refused:unknown",
      minimumIntervalMs: 60 * 60 * 1_000,
    })).toEqual({ accepted: true, reason: "accepted" });
    expect(harness.messages[2]?.properties).not.toHaveProperty("refusal_code");
    expect(JSON.stringify(harness.messages)).not.toContain("directory.example.test");
    fs.rmSync(harness.root, { recursive: true, force: true });
  });

  it("keeps a renderer-crash report to the reason and the outcome", () => {
    const harness = makeHarness();

    expect(harness.service.captureInternal({
      event: "ade_renderer_recovered",
      surface: "desktop",
      properties: {
        crash_reason: "oom",
        recovered: true,
        // A crash handler has the window's URL and title in scope; neither may
        // cross the boundary.
        url: "file:///Users/alice/private-project/index.html",
        window_title: "secret-project — ADE",
      },
    })).toEqual({ accepted: true, reason: "accepted" });

    expect(harness.messages).toHaveLength(1);
    expect(harness.messages[0]?.properties).toMatchObject({ crash_reason: "oom", recovered: true });
    expect(JSON.stringify(harness.messages)).not.toContain("private-project");
    expect(JSON.stringify(harness.messages)).not.toContain("secret-project");
    fs.rmSync(harness.root, { recursive: true, force: true });
  });

  it("still reports the renderer crash that exhausted the recovery budget", () => {
    // The recovery budget allows 3 reloads per rolling 60s. At an equal
    // per-minute analytics budget the three successes consumed it and the one
    // occurrence that matters most — the window stayed down — was always
    // dropped as rate-limited.
    const harness = makeHarness();
    const capture = (recovered: boolean) => harness.service.captureInternal({
      event: "ade_renderer_recovered",
      surface: "desktop",
      properties: { crash_reason: "crashed", recovered },
    });

    expect(capture(true)).toEqual({ accepted: true, reason: "accepted" });
    expect(capture(true)).toEqual({ accepted: true, reason: "accepted" });
    expect(capture(true)).toEqual({ accepted: true, reason: "accepted" });
    expect(capture(false)).toEqual({ accepted: true, reason: "accepted" });

    expect(harness.messages).toHaveLength(4);
    expect(harness.messages[3]?.properties).toMatchObject({ recovered: false });
    fs.rmSync(harness.root, { recursive: true, force: true });
  });

  it("does not forward arbitrary build-controlled version text", () => {
    const harness = makeHarness({ appVersion: "../../private/project\nsecret" });
    expect(harness.service.capture({
      event: "ade_app_opened",
      surface: "api",
    })).toEqual({ accepted: true, reason: "accepted" });
    const message = harness.messages[0] as { properties: Record<string, unknown> };
    expect(message.properties.app_version).toBe("unknown");
    expect(JSON.stringify(message)).not.toContain("private/project");
    fs.rmSync(harness.root, { recursive: true, force: true });
  });

  it("rejects oversized action and error text before normalization", () => {
    const harness = makeHarness();
    const oversized = "timeout".repeat(50_000);
    expect(harness.service.capture({
      event: "ade_error",
      surface: "api",
      properties: {
        feature: "work",
        action: oversized,
        error_kind: oversized,
      },
    })).toEqual({ accepted: true, reason: "accepted" });
    const message = harness.messages[0] as { properties: Record<string, unknown> };
    expect(message.properties).not.toHaveProperty("action");
    expect(message.properties).not.toHaveProperty("error_kind");
    fs.rmSync(harness.root, { recursive: true, force: true });
  });

  it("keeps marketing traffic structurally outside canonical product events", () => {
    const harness = makeHarness();
    expect(harness.service.capture({
      event: "ade_screen_viewed",
      surface: "web",
      properties: { screen: "work", route_kind: "marketing" },
    })).toEqual({ accepted: true, reason: "accepted" });
    const message = harness.messages[0] as { properties: Record<string, unknown> };
    expect(message.properties).not.toHaveProperty("route_kind");
    fs.rmSync(harness.root, { recursive: true, force: true });
  });

  it("shares restart-safe quotas and dedupe state across processes", () => {
    let nowMs = Date.parse("2026-07-13T12:00:00.000Z");
    const first = makeHarness({ dailyBudget: 25, now: () => nowMs });
    const second = makeHarness({
      root: first.root,
      messages: first.messages,
      dailyBudget: 25,
      now: () => nowMs,
    });
    const event = {
      event: "ade_feature_used" as const,
      surface: "api" as const,
      properties: { feature: "work", action: "chat.create" },
    };

    expect(first.service.capture({ ...event, dedupeKey: "shared-secret-key" }).accepted).toBe(true);
    expect(second.service.capture({ ...event, dedupeKey: "shared-secret-key" })).toEqual({
      accepted: false,
      reason: "duplicate",
    });
    for (let index = 0; index < 24; index += 1) {
      nowMs += 61_000;
      const service = index % 2 === 0 ? first.service : second.service;
      expect(service.capture({ ...event, dedupeKey: `event:${index}` }).accepted).toBe(true);
    }
    nowMs += 61_000;
    expect(second.service.capture({ ...event, dedupeKey: "over-budget" })).toEqual({
      accepted: false,
      reason: "daily_budget",
    });
    expect(first.messages).toHaveLength(25);
    expect(fs.readFileSync(path.join(first.root, "analytics.json"), "utf8")).not.toContain("shared-secret-key");
    fs.rmSync(first.root, { recursive: true, force: true });
  });

  it("names the machine on every event, and a state file copied to another computer becomes a new install", () => {
    let nowMs = Date.parse("2026-07-13T12:00:00.000Z");
    const machineA = machineTelemetryIdFor("4c4c4544-0042-3510-8051-b4c04f4d3232", "/Users/ada/.ade", "darwin");
    const machineB = machineTelemetryIdFor("1d0e2f3a-4b5c-6d7e-8f90-a1b2c3d4e5f6", "/Users/ada/.ade", "darwin");
    // One computer, one home: the same id every time, never the raw identifier;
    // another ADE home on it (Alpha) is another install.
    expect(machineA).toMatch(/^[0-9a-f]{16}$/);
    expect(machineTelemetryIdFor("4c4c4544-0042-3510-8051-b4c04f4d3232", "/Users/ada/.ade/", "darwin")).toBe(machineA);
    expect(machineTelemetryIdFor("4c4c4544-0042-3510-8051-b4c04f4d3232", "/Users/ada/.ade-alpha", "darwin")).not.toBe(machineA);
    expect(machineA).not.toBe(machineB);

    const event = { event: "ade_feature_used" as const, surface: "api" as const, projectId: "project-1", properties: { feature: "work", action: "chat.create" } };
    const capture = (machineId: () => string | null | undefined) => {
      nowMs += 61_000;
      const harness = makeHarness({ root: first.root, messages: first.messages, now: () => nowMs, machineId });
      expect(harness.service.capture(event).accepted).toBe(true);
      return first.messages[first.messages.length - 1] as { distinctId: string; properties: Record<string, unknown> };
    };
    const first = makeHarness({ now: () => nowMs, machineId: () => machineA });
    expect(first.service.capture(event).accepted).toBe(true);
    const original = first.messages[0] as { distinctId: string; properties: Record<string, unknown> };
    expect(original.properties.machine_id).toBe(machineA);

    // The same computer in a later process: the same install.
    const restarted = capture(() => machineA);
    expect(restarted.distinctId).toBe(original.distinctId);
    expect(restarted.properties.project_id).toBe(original.properties.project_id);

    // The whole home copied onto another computer: a new install, whose
    // events do not pass as the first one's and hash its projects anew.
    const copied = capture(() => machineB);
    expect(copied.properties.machine_id).toBe(machineB);
    expect(copied.distinctId).not.toBe(original.distinctId);
    expect(copied.properties.project_id).not.toBe(original.properties.project_id);
    const state = JSON.parse(fs.readFileSync(path.join(first.root, "analytics.json"), "utf8")) as Record<string, unknown>;
    expect(state.machineId).toBe(machineB);
    expect(JSON.stringify(state)).not.toContain("4c4c4544");

    // An OS with no machine identifier sends no `machine_id` and keeps the install.
    const unknown = capture(() => null);
    expect(unknown.properties).not.toHaveProperty("machine_id");
    expect(unknown.distinctId).toBe(copied.distinctId);
    fs.rmSync(first.root, { recursive: true, force: true });
  });

  it("deduplicates noisy UI events and enforces a hard daily ceiling", () => {
    let nowMs = Date.parse("2026-07-13T12:00:00.000Z");
    const harness = makeHarness({ dailyBudget: 25, now: () => nowMs });
    const input = {
      event: "ade_screen_viewed" as const,
      surface: "cli" as const,
      dedupeKey: "cli:details_help",
      minimumIntervalMs: 60_000,
      properties: { screen: "details_help" },
    };

    expect(harness.service.capture(input).accepted).toBe(true);
    expect(harness.service.capture(input)).toEqual({ accepted: false, reason: "duplicate" });
    nowMs += 61_000;
    expect(harness.service.capture(input).accepted).toBe(true);

    for (let index = 0; index < 23; index += 1) {
      nowMs += 61_000;
      expect(harness.service.capture({ ...input, dedupeKey: `screen:${index}` }).accepted).toBe(true);
    }
    nowMs += 61_000;
    expect(harness.service.capture({ ...input, dedupeKey: "over-budget" })).toEqual({
      accepted: false,
      reason: "daily_budget",
    });
    expect(harness.messages).toHaveLength(25);
    fs.rmSync(harness.root, { recursive: true, force: true });
  });

  it("rolls back quota, minute, and dedupe reservations after a synchronous transport failure", () => {
    const harness = makeHarness({
      captureClientMessage: () => {
        throw new Error("PostHog analytics queue is full");
      },
    });
    expect(harness.service.capture({
      event: "ade_feature_used",
      surface: "api",
      dedupeKey: "retry-after-transport-failure",
      properties: { feature: "work", action: "work.startCliSession", outcome: "started" },
    })).toEqual({ accepted: false, reason: "transport_error" });

    expect(harness.service.getStatus()).toMatchObject({ acceptedToday: 0, droppedToday: 1 });
    const state = JSON.parse(fs.readFileSync(path.join(harness.root, "analytics.json"), "utf8")) as {
      quota: {
        acceptedByEvent: Record<string, number>;
        minuteWindows: Record<string, number[]>;
        dedupe: Record<string, number>;
      };
    };
    expect(state.quota.acceptedByEvent).not.toHaveProperty("ade_feature_used");
    expect(state.quota.minuteWindows).not.toHaveProperty("ade_feature_used");
    expect(state.quota.dedupe).toEqual({});
    fs.rmSync(harness.root, { recursive: true, force: true });
  });

  it("is inert without configuration and honors the persisted opt-out", () => {
    const unconfigured = makeHarness({ token: "" });
    expect(unconfigured.service.capture({ event: "ade_app_opened", surface: "desktop" })).toEqual({
      accepted: false,
      reason: "not_configured",
    });
    expect(unconfigured.messages).toHaveLength(0);
    expect(fs.existsSync(path.join(unconfigured.root, "analytics.json"))).toBe(false);

    const configured = makeHarness();
    expect(configured.service.setEnabled(false).effective).toBe(false);
    expect(configured.service.capture({ event: "ade_app_opened", surface: "desktop" })).toEqual({
      accepted: false,
      reason: "disabled",
    });
    expect(configured.messages).toHaveLength(0);
    expect(JSON.parse(fs.readFileSync(path.join(configured.root, "analytics.json"), "utf8"))).toMatchObject({
      version: 2,
      enabled: false,
    });
    const unconfiguredRestart = makeHarness({ root: configured.root, token: "" });
    expect(unconfiguredRestart.service.getStatus()).toMatchObject({
      configured: false,
      enabled: false,
      effective: false,
    });
    fs.rmSync(unconfigured.root, { recursive: true, force: true });
    fs.rmSync(configured.root, { recursive: true, force: true });
  });

  it.each(["GITHUB_ACTIONS", "CI", "ADE_TEMPLATE_CHECK"] as const)(
    "accepts nothing when %s is set",
    (name) => {
      vi.stubEnv(name, "true");
      const harness = makeHarness();
      expect(harness.service.capture({ event: "ade_app_opened", surface: "desktop" })).toEqual({
        accepted: false,
        reason: "disabled",
      });
      expect(harness.messages).toHaveLength(0);
      fs.rmSync(harness.root, { recursive: true, force: true });
    },
  );

  it("tags a development-channel send as internal when analytics is enabled", () => {
    const harness = makeHarness({ releaseChannel: "development" });
    expect(harness.service.capture({ event: "ade_app_opened", surface: "desktop" })).toEqual({
      accepted: true,
      reason: "accepted",
    });
    expect(harness.messages[0]).toMatchObject({
      properties: { is_internal: true, environment: "development", release_channel: "development" },
    });
    // The event is internal. The account is not: `$identify` never lowers
    // the person flag, so a development sign-in must not set it.
    harness.service.identifyAccount("clerk_user_real_1");
    const identify = harness.messages.find((message) => message.event === "$identify") as
      | { properties: { $set: Record<string, unknown> } }
      | undefined;
    expect(identify?.properties).toMatchObject({ is_internal: true, environment: "development" });
    expect(identify?.properties.$set).not.toHaveProperty("is_internal");
    fs.rmSync(harness.root, { recursive: true, force: true });

    // `NODE_ENV=development` with the opt-in is a development send even when
    // the build has no release channel. The person stays unmarked.
    const byNodeEnv = makeHarness();
    expect(byNodeEnv.service.capture({ event: "ade_app_opened", surface: "desktop" })).toEqual({
      accepted: true,
      reason: "accepted",
    });
    expect(byNodeEnv.messages[0]).toMatchObject({
      properties: { is_internal: true, environment: "development" },
    });
    byNodeEnv.service.identifyAccount("clerk_user_real_2");
    const nodeIdentify = byNodeEnv.messages.find((message) => message.event === "$identify") as
      | { properties: { $set: Record<string, unknown> } & Record<string, unknown> }
      | undefined;
    expect(nodeIdentify?.properties).toMatchObject({ is_internal: true, environment: "development" });
    expect(nodeIdentify?.properties.$set).not.toHaveProperty("is_internal");
    fs.rmSync(byNodeEnv.root, { recursive: true, force: true });
  });

  it("is inert in development unless analytics is explicitly enabled", () => {
    vi.stubEnv("ADE_ENABLE_PRODUCT_ANALYTICS_IN_DEVELOPMENT", "0");
    const harness = makeHarness();
    expect(harness.service.captureInternal({
      event: "ade_app_installed",
      surface: "desktop",
      properties: { install_source: "development" },
    })).toEqual({ accepted: false, reason: "disabled" });
    expect(harness.messages).toHaveLength(0);
    expect(fs.existsSync(path.join(harness.root, "analytics.json"))).toBe(false);
    fs.rmSync(harness.root, { recursive: true, force: true });
  });

  it("recognizes the unpackaged desktop runtime as development when NODE_ENV is unset", () => {
    vi.stubEnv("NODE_ENV", "");
    vi.stubEnv("ADE_ENABLE_PRODUCT_ANALYTICS_IN_DEVELOPMENT", "0");
    const harness = makeHarness({ runtimeMode: "desktop_development" });

    expect(harness.service.capture({ event: "ade_app_opened", surface: "desktop" })).toEqual({
      accepted: false,
      reason: "disabled",
    });
    expect(harness.messages).toHaveLength(0);
    expect(fs.existsSync(path.join(harness.root, "analytics.json"))).toBe(false);
    fs.rmSync(harness.root, { recursive: true, force: true });
  });

  it("drops queued transport work immediately when the user opts out", () => {
    const harness = makeHarness();
    expect(harness.service.capture({ event: "ade_app_opened", surface: "desktop" }).accepted).toBe(true);

    expect(harness.service.setEnabled(false).effective).toBe(false);
    expect(harness.shutdownArgs).toEqual([[1_500, { flush: false }]]);
    fs.rmSync(harness.root, { recursive: true, force: true });
  });

  it("keeps withdrawal immediate and restart-safe while the state lock is contended", () => {
    let nowMs = Date.parse("2026-07-13T12:00:00.000Z");
    const harness = makeHarness({ now: () => nowMs });
    expect(harness.service.capture({ event: "ade_app_opened", surface: "desktop" }).accepted).toBe(true);
    const preWithdrawalOccurredAt = new Date(nowMs).toISOString();
    const lockPath = path.join(harness.root, "analytics.json.lock");
    fs.mkdirSync(lockPath);

    nowMs += 60_000;
    expect(harness.service.setEnabled(false)).toMatchObject({
      enabled: false,
      effective: false,
    });
    expect(harness.shutdownArgs).toEqual([[1_500, { flush: false }]]);
    expect(fs.existsSync(path.join(harness.root, "analytics.json.disabled"))).toBe(true);
    fs.rmdirSync(lockPath);

    expect(harness.service.getStatus()).toMatchObject({ enabled: false, effective: false });
    expect(harness.service.capture({ event: "ade_app_opened", surface: "desktop" })).toEqual({
      accepted: false,
      reason: "disabled",
    });

    const restarted = makeHarness({ root: harness.root, now: () => nowMs });
    expect(restarted.service.getStatus()).toMatchObject({ enabled: false, effective: false });
    nowMs += 60_000;
    expect(restarted.service.setEnabled(true)).toMatchObject({ enabled: true, effective: true });
    const consentSince = restarted.service.getExportConsentSince();
    expect(consentSince).toBe(new Date(nowMs).toISOString());
    expect(Date.parse(preWithdrawalOccurredAt)).toBeLessThan(Date.parse(consentSince!));
    expect(fs.existsSync(path.join(harness.root, "analytics.json.disabled"))).toBe(false);
    fs.rmSync(harness.root, { recursive: true, force: true });
  });

  it("cancels another process's queued client on the next status read after the shared opt-out marker appears", async () => {
    const first = makeHarness();
    expect(first.service.capture({ event: "ade_app_opened", surface: "desktop" }).accepted).toBe(true);

    const second = makeHarness({ root: first.root });
    expect(second.service.setEnabled(false)).toMatchObject({ enabled: false, effective: false });
    // Drive the reconcile explicitly instead of racing the cross-process fs
    // watcher: getStatus() re-reads the shared opt-out marker synchronously via
    // the same reconcileOptOutMarker() the watcher callback runs.
    expect(first.service.getStatus()).toMatchObject({ enabled: false, effective: false });
    expect(first.shutdownArgs).toEqual([[1_500, { flush: false }]]);
    await expect(first.service.flush()).resolves.toBe(true);

    await first.service.shutdown();
    await second.service.shutdown();
    fs.rmSync(first.root, { recursive: true, force: true });
  });

  it("honors another process's explicit opt-in after a shared opt-out on the next status read", async () => {
    const first = makeHarness();
    expect(first.service.capture({ event: "ade_app_opened", surface: "desktop" }).accepted).toBe(true);

    const second = makeHarness({ root: first.root });
    expect(second.service.setEnabled(false)).toMatchObject({ enabled: false, effective: false });
    // Same synchronous reconcile as above rather than a real-timer watcher race.
    expect(first.service.getStatus()).toMatchObject({ enabled: false, effective: false });
    expect(first.shutdownArgs).toEqual([[1_500, { flush: false }]]);

    expect(second.service.setEnabled(true)).toMatchObject({ enabled: true, effective: true });
    expect(first.service.getStatus()).toMatchObject({ enabled: true, effective: true });
    expect(first.service.capture({ event: "ade_screen_viewed", surface: "desktop" })).toEqual({
      accepted: true,
      reason: "accepted",
    });

    await first.service.shutdown();
    await second.service.shutdown();
    fs.rmSync(first.root, { recursive: true, force: true });
  });

  it("fails closed when an existing consent/quota state file is malformed", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ade-product-analytics-invalid-state-"));
    const stateFile = path.join(root, "analytics.json");
    fs.writeFileSync(stateFile, "{truncated", { mode: 0o600 });
    const harness = makeHarness({ root });

    expect(harness.service.getStatus()).toMatchObject({ enabled: false, effective: false });
    expect(harness.service.capture({ event: "ade_app_opened", surface: "desktop" })).toEqual({
      accepted: false,
      reason: "disabled",
    });
    expect(fs.readFileSync(stateFile, "utf8")).toBe("{truncated");
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("reserves aggregate and lifecycle events for trusted internal producers", () => {
    const harness = makeHarness();
    const input = {
      event: "ade_daily_usage_summary" as const,
      surface: "api" as const,
      properties: { summary_kind: "overall", interaction_count: 9 },
    };

    expect(harness.service.capture(input)).toEqual({ accepted: false, reason: "invalid_event" });
    expect(harness.service.captureInternal(input)).toEqual({ accepted: true, reason: "accepted" });
    expect(harness.messages).toHaveLength(1);
    fs.rmSync(harness.root, { recursive: true, force: true });
  });

  it("sends a typed survey answer without emails, absolute paths, or secrets, and keeps links and relative paths", () => {
    const answers: Array<[string, string, string]> = [
      ["email", "write me at alice.smith+ade@example.co.uk please", "write me at [email] please"],
      ["posix", "crashed opening /Users/alice/secret-project/src/a.ts at file:///Users/alice/x.ts", "crashed opening [path] at [path]"],
      ["home", "my config in ~/work/client-repo broke", "my config in [path] broke"],
      ["windows", "C:\\Users\\alice\\repo failed", "[path] failed"],
      ["unc", "the share \\\\fileserver\\team\\repo hung", "the share [path] hung"],
      ["slashes", "C:/Users/alice/demo and path:/Users/alice/project", "[path] and path:[path]"],
      ["homeOnly", "lost ~/client-repo again", "lost [path] again"],
      ["quoted", 'password="hunter two" leaked', "password=[redacted] leaked"],
      ["kept", "see https://ade-app.dev/docs and src/app.ts", "see https://ade-app.dev/docs and src/app.ts"],
    ];
    const harness = makeHarness();
    expect(harness.service.captureInternal({
      event: "survey sent",
      surface: "desktop",
      survey: {
        surveyId: "01a18eaa-49f4-0000-0000-000000000000",
        surveyName: "[ade:pmf] Product fit",
        iteration: null,
        questions: [
          ...answers.map(([id]) => ({ id, question: `Question ${id}` })),
          { id: "secret", question: "Anything else?" },
        ],
        submissionId: "22222222-2222-4222-8222-222222222222",
        completed: true,
        responses: {
          ...Object.fromEntries(answers.map(([id, raw]) => [id, raw])),
          secret: "token ghp_abcdefghijklmnopqrstuvwxyz0123456789",
        },
      },
    })).toEqual({ accepted: true, reason: "accepted" });

    const properties = harness.messages[0]?.properties as Record<string, unknown>;
    for (const [id, , expected] of answers) expect(properties[`$survey_response_${id}`]).toBe(expected);
    expect(properties.$survey_response_secret).not.toContain("ghp_abcdefghijklmnopqrstuvwxyz0123456789");
    expect(JSON.stringify(harness.messages)).not.toMatch(/alice|fileserver|client-repo/);
    fs.rmSync(harness.root, { recursive: true, force: true });
  });

  it("captures install and activation milestones only once across restarts", () => {
    let nowMs = Date.parse("2026-07-13T12:00:00.000Z");
    const first = makeHarness({ now: () => nowMs });

    expect(first.service.captureInternal({
      event: "ade_app_installed",
      surface: "desktop",
      properties: { install_source: "direct_download" },
    })).toEqual({ accepted: true, reason: "accepted" });
    nowMs += 91_000;
    expect(first.service.captureInternal({
      event: "ade_activated",
      surface: "api",
      properties: { trigger: "work_session_completed", time_since_install_seconds: 999_999 },
    })).toEqual({ accepted: true, reason: "accepted" });

    const activation = first.messages[1] as { properties: Record<string, unknown> };
    expect(activation.properties.time_since_install_seconds).toBe(91);

    const restarted = makeHarness({ root: first.root, messages: first.messages, now: () => nowMs });
    expect(restarted.service.captureInternal({
      event: "ade_app_installed",
      surface: "desktop",
      properties: { install_source: "homebrew" },
    })).toEqual({ accepted: false, reason: "duplicate" });
    expect(restarted.service.captureInternal({
      event: "ade_activated",
      surface: "api",
      properties: { trigger: "work_session_completed" },
    })).toEqual({ accepted: false, reason: "duplicate" });
    expect(first.messages).toHaveLength(2);
    expect(restarted.service.getStatus().droppedToday).toBe(0);
    fs.rmSync(first.root, { recursive: true, force: true });
  });

  it("re-sends an undelivered milestone with its first uuid and moment, and keeps a delivered one to one send", async () => {
    let nowMs = Date.parse("2026-07-13T12:00:00.000Z");
    let deliveryFails = true;
    const first = makeHarness({
      now: () => nowMs,
      flush: async () => {
        if (deliveryFails) throw new Error("network unavailable");
      },
    });
    const activate = (harness: ReturnType<typeof makeHarness>) => harness.service.captureInternal({
      event: "ade_activated",
      surface: "api",
      properties: { trigger: "work_session_completed" },
    });

    expect(activate(first)).toEqual({ accepted: true, reason: "accepted" });
    await vi.waitFor(() => expect(first.flushes).toBe(1));
    // Still in flight as far as anyone can tell: a second turn does not send.
    nowMs += 60_000;
    expect(activate(first)).toEqual({ accepted: false, reason: "duplicate" });

    // The process that sent it is gone and delivery never confirmed. The next
    // day (the event's own daily cap is one), a new process sends it again.
    nowMs += 24 * 60 * 60_000;
    deliveryFails = false;
    const restarted = makeHarness({ root: first.root, messages: first.messages, now: () => nowMs });
    expect(activate(restarted)).toEqual({ accepted: true, reason: "accepted" });
    const activations = () => first.messages.filter((message) => message.event === "ade_activated");
    const [sent, resent] = activations() as Array<{ uuid: string; timestamp?: Date }>;
    expect(resent?.uuid).toBe(sent?.uuid);
    expect(resent?.timestamp?.getTime()).toBe(Date.parse("2026-07-13T12:00:00.000Z"));

    // Delivered and confirmed: never again, in this process or the next.
    await vi.waitFor(() => {
      const state = JSON.parse(fs.readFileSync(path.join(first.root, "analytics.json"), "utf8"));
      expect(state.activatedAtMs).toBe(Date.parse("2026-07-13T12:00:00.000Z"));
    });
    nowMs += 24 * 60 * 60_000;
    const later = makeHarness({ root: first.root, messages: first.messages, now: () => nowMs });
    expect(activate(later)).toEqual({ accepted: false, reason: "duplicate" });
    expect(activations()).toHaveLength(2);
    fs.rmSync(first.root, { recursive: true, force: true });
  });

  it("marks the first app open once per client, and none for an install that predates the marker", () => {
    let nowMs = Date.parse("2026-07-13T12:00:00.000Z");
    const harness = makeHarness({ now: () => nowMs });
    const open = (surface: "desktop" | "cli" | "web") => {
      nowMs += 60_000;
      harness.service.capture({ event: "ade_app_opened", surface });
      return harness.messages.at(-1)?.properties as Record<string, unknown>;
    };
    expect(open("desktop").first_open).toBe(true);
    expect(open("desktop")).not.toHaveProperty("first_open");
    expect(open("cli")).toMatchObject({ first_open: true, client: "cli" });
    expect(open("web")).toMatchObject({ first_open: true, client: "web" });

    const statePath = path.join(harness.root, "analytics.json");
    const existing = JSON.parse(fs.readFileSync(statePath, "utf8")) as Record<string, unknown>;
    delete existing.openedSurfaces;
    fs.writeFileSync(statePath, `${JSON.stringify(existing)}\n`);
    const upgraded = makeHarness({ root: harness.root });
    upgraded.service.capture({ event: "ade_app_opened", surface: "mobile" });
    expect(upgraded.messages[0]?.properties).not.toHaveProperty("first_open");
    fs.rmSync(harness.root, { recursive: true, force: true });
  });

  it.each([
    ["dev build", { isPackaged: false, execPath: "/Applications/ADE.app/Contents/MacOS/ADE" }, "development"],
    ["configured", { isPackaged: true, execPath: "/x/ADE", configuredSource: "install_script" }, "install_script"],
    ["mac app", { isPackaged: true, execPath: "/Applications/ADE.app/Contents/MacOS/ADE" }, "direct_download"],
    ["mac app from a cask", {
      isPackaged: true,
      execPath: "/Applications/ADE.app/Contents/MacOS/ADE",
      caskroomExists: () => true,
    }, "homebrew"],
    ["windows installer", { isPackaged: true, execPath: "C:\\Users\\a\\AppData\\Local\\Programs\\ADE\\ADE.exe" }, "direct_download"],
    ["brain installer", { isPackaged: true, execPath: "/home/a/.ade/bin/ade" }, "install_script"],
    ["brain installer, windows", { isPackaged: true, execPath: "C:\\Users\\a\\.ade\\bin\\ade.exe" }, "install_script"],
    ["brain under a Homebrew node", { isPackaged: true, execPath: "/opt/homebrew/Cellar/node@22/22.1.0/bin/node" }, "unknown"],
  ])("detects the install source: %s", (_label, input, expected) => {
    expect(detectInstallSource({ realpath: (candidate) => candidate, caskroomExists: () => false, ...input }))
      .toBe(expected);
  });

  it("migrates legacy analytics state without backfilling false install or activation events", () => {
    const first = makeHarness();
    first.service.capture({ event: "ade_app_opened", surface: "desktop" });
    const statePath = path.join(first.root, "analytics.json");
    const legacy = JSON.parse(fs.readFileSync(statePath, "utf8")) as Record<string, unknown>;
    legacy.version = 1;
    delete legacy.anonymousId;
    delete legacy.identifiedUserHash;
    delete legacy.installedAtMs;
    delete legacy.installCapturedAtMs;
    delete legacy.activatedAtMs;
    fs.writeFileSync(statePath, `${JSON.stringify(legacy)}\n`);

    const restarted = makeHarness({ root: first.root, messages: first.messages });
    expect(restarted.service.captureInternal({
      event: "ade_app_installed",
      surface: "desktop",
      properties: { install_source: "direct_download" },
    })).toEqual({ accepted: false, reason: "duplicate" });
    expect(restarted.service.captureInternal({
      event: "ade_activated",
      surface: "api",
      properties: { trigger: "work_session_completed" },
    })).toEqual({ accepted: false, reason: "duplicate" });
    fs.rmSync(first.root, { recursive: true, force: true });
  });

  it("identifies a known account pseudonymously and rotates identity on sign-out", () => {
    const harness = makeHarness();
    harness.service.capture({ event: "ade_app_opened", surface: "desktop" });
    const anonymousId = harness.messages[0]?.distinctId;

    expect(harness.service.identifyAccount("clerk_user_private_123")).toEqual({
      accepted: true,
      reason: "accepted",
    });
    const identify = harness.messages[1] as {
      distinctId: string;
      event: string;
      properties: Record<string, unknown>;
    };
    expect(identify.event).toBe("$identify");
    expect(identify.distinctId).toMatch(/^ade_user_[0-9a-f]{32}$/);
    expect(identify.properties).toMatchObject({
      $anon_distinct_id: anonymousId,
      $set: {
        plan: "free",
        platform: process.platform,
        app_version: "1.2.3",
        clerk_user_id: "clerk_user_private_123",
      },
      $geoip_disable: true,
    });
    // An unmarked machine never sends `is_internal: false`: that would clear
    // the internal flag the account directory set from Clerk.
    expect(identify.properties.$set).not.toHaveProperty("is_internal");
    expect(harness.service.identifyAccount("clerk_user_private_123")).toEqual({
      accepted: false,
      reason: "duplicate",
    });

    harness.service.capture({ event: "ade_screen_viewed", surface: "desktop" });
    expect(harness.messages[2]?.distinctId).toBe(identify.distinctId);
    expect(harness.service.resetAccountIdentity()).toBe(true);
    harness.service.capture({ event: "ade_project_opened", surface: "desktop" });
    expect(harness.messages[3]?.distinctId).toMatch(/^ade_[0-9a-f]{32}$/);
    expect(harness.messages[3]?.distinctId).not.toBe(anonymousId);
    expect(harness.messages[3]?.distinctId).not.toBe(identify.distinctId);
    fs.rmSync(harness.root, { recursive: true, force: true });
  });

  it.each([
    ["a macOS home path", "/Users/alice/Projects/secret-repo/src/app.ts", "/Users/alice/.ade/node_modules/foo/index.js"],
    ["a Windows profile path", "C:\\Users\\alice\\secret-repo\\src\\app.ts", "C:\\Users\\alice\\AppData\\Local\\ADE\\resources\\app.asar\\dist\\main\\main.cjs"],
    ["a file URL", "file:///Users/alice/secret-repo/src/app.ts", "file:///Applications/ADE.app/Contents/Resources/app.asar/dist/main/main.cjs"],
    ["a bundle URL carrying a token", "/home/alice/secret-repo/app.ts", "https://cdn.alice.dev/assets/app.js?token=sk-ant-api03-zyxwvzyxwvzyxwvzyxwv"],
  ])("mirrors a Sentry error to $exception without %s, an email or a token", (_label, messagePath, framePath) => {
    const harness = makeHarness();
    setSentryEventMirror(createExceptionAnalyticsMirror({ analytics: harness.service, surface: "desktop" }));
    try {
      const error = new TypeError(`open ${messagePath} for alice@example.com with sk-ant-api03-abcdefabcdefabcdefabcdef`);
      createSentryEventHooks().beforeSend({
        level: "error",
        release: "ade@1.2.130-beta.3",
        fingerprint: ["provider", "claude", "auth"],
        tags: { process: "main" },
        exception: { values: [{
          type: "TypeError",
          value: error.message,
          mechanism: { type: "onunhandledrejection", handled: false },
          stacktrace: { frames: [{ filename: framePath, function: "runAction", lineno: 12, colno: 3, in_app: true, vars: { secret: "x" } }] },
        }] },
      }, { originalException: error });

      const sent = harness.messages.find((message) => message.event === "$exception") as
        | { properties: Record<string, unknown> }
        | undefined;
      expect(sent, "the error reached PostHog").toBeTruthy();
      const payload = JSON.stringify(sent);
      for (const leaked of ["alice", "secret-repo", "example.com", "sk-ant-api03", "AppData", "Applications"]) {
        expect(payload).not.toContain(leaked);
      }
      const [exception] = sent!.properties.$exception_list as Array<{ type: string; value: string; stacktrace: { frames: Array<Record<string, unknown>> } }>;
      expect(exception.type).toBe("TypeError");
      expect(exception.value).toContain("[path]");
      expect(exception.stacktrace.frames[0]).toMatchObject({ function: "runAction", lineno: 12, in_app: true });
      expect(exception.stacktrace.frames[0]).not.toHaveProperty("vars");
      expect(sent!.properties).toMatchObject({
        $exception_fingerprint: "provider|claude|auth",
        error_app_version: "1.2.130-beta.3",
        process: "main",
      });
    } finally {
      setSentryEventMirror(null);
      fs.rmSync(harness.root, { recursive: true, force: true });
    }
  });

  it("sends one content-free $ai_generation per turn, outside the shared daily ceiling", () => {
    const harness = makeHarness({ dailyBudget: 25 });
    for (let index = 0; index < 30; index += 1) {
      harness.service.capture({ event: "ade_feature_used", surface: "desktop", properties: { feature: "chat", action: "chat.send", outcome: "success" } });
    }
    captureAgentTurnSettledAnalytics({
      analytics: harness.service,
      projectId: "project-1",
      event: settledEvent({ provider: "claude", model: "anthropic/claude-opus-5-5", usage: { inputTokens: 1200, outputTokens: 340 }, costUsd: 0.0421, durationMs: 18_450 }),
    });
    captureAgentTurnSettledAnalytics({
      analytics: harness.service,
      projectId: "project-1",
      event: settledEvent({ turnId: "turn-2", provider: "opencode", model: "lmstudio/acme-internal-finetune", status: "failed" }),
    });
    // A repeated settle of the same turn is the same PostHog event.
    captureAgentTurnSettledAnalytics({
      analytics: harness.service,
      projectId: "project-1",
      event: settledEvent({ provider: "claude", model: "anthropic/claude-opus-5-5" }),
    });

    const generations = harness.messages.filter((message) => message.event === "$ai_generation") as Array<{
      uuid: string;
      properties: Record<string, unknown>;
    }>;
    expect(generations).toHaveLength(3);
    expect(generations[0]!.uuid).toBe(generations[2]!.uuid);
    expect(generations[0]!.properties).toMatchObject({
      $ai_provider: "claude",
      $ai_model: "anthropic/claude-opus-5-5",
      $ai_input_tokens: 1200,
      $ai_output_tokens: 340,
      $ai_total_cost_usd: 0.0421,
      $ai_latency: 18.45,
      $ai_is_error: false,
    });
    expect(generations[0]!.properties.$ai_trace_id).toBe(generations[0]!.properties.session_id);
    // A model outside the catalog is a name the person chose.
    expect(generations[1]!.properties).toMatchObject({ $ai_provider: "opencode", $ai_model: "other", $ai_is_error: true });
    expect(JSON.stringify(generations)).not.toContain("acme-internal-finetune");
    for (const field of ["$ai_input", "$ai_output_choices", "$ai_tools"]) {
      expect(generations[0]!.properties).not.toHaveProperty(field);
    }
    fs.rmSync(harness.root, { recursive: true, force: true });
  });

  it("marks the person internal from an internal install, and only ever raises the flag", () => {
    const previous = process.env.ADE_ANALYTICS_INTERNAL;
    process.env.ADE_ANALYTICS_INTERNAL = "1";
    try {
      const harness = makeHarness();
      harness.service.identifyAccount("clerk_user_team_1");
      const identify = harness.messages.find((message) => message.event === "$identify") as
        | { properties: { $set: Record<string, unknown> } }
        | undefined;
      expect(identify, "identify was sent").toBeTruthy();
      expect(identify?.properties.$set.is_internal).toBe(true);
      expect(identify?.properties.$set.clerk_user_id).toBe("clerk_user_team_1");
      fs.rmSync(harness.root, { recursive: true, force: true });
    } finally {
      if (previous === undefined) delete process.env.ADE_ANALYTICS_INTERNAL;
      else process.env.ADE_ANALYTICS_INTERNAL = previous;
    }
  });

  it.each([
    { quota: "daily", expectedReason: "daily_budget" },
    { quota: "minute", expectedReason: "rate_limited" },
  ] as const)("clears the prior account when a switched identify hits the $quota quota", ({
    quota,
    expectedReason,
  }) => {
    const nowMs = Date.parse("2026-07-13T12:00:00.000Z");
    const first = makeHarness({ now: () => nowMs });
    expect(first.service.identifyAccount("account_one").accepted).toBe(true);
    const priorIdentity = first.messages[0]?.distinctId;
    const statePath = path.join(first.root, "analytics.json");
    const persisted = JSON.parse(fs.readFileSync(statePath, "utf8")) as {
      identifiedUserHash: string | null;
      quota: {
        identifyAccepted: number;
        identifyMinuteWindow: number[];
      };
    };
    if (quota === "daily") {
      persisted.quota.identifyAccepted = 3;
      persisted.quota.identifyMinuteWindow = [];
    } else {
      persisted.quota.identifyAccepted = 1;
      persisted.quota.identifyMinuteWindow = [nowMs - 1_000, nowMs];
    }
    fs.writeFileSync(statePath, `${JSON.stringify(persisted)}\n`);

    const restarted = makeHarness({
      root: first.root,
      messages: first.messages,
      now: () => nowMs,
    });
    expect(restarted.service.identifyAccount("account_two")).toEqual({
      accepted: false,
      reason: expectedReason,
    });
    expect(restarted.service.identifiedUserHashForTesting()).toBeNull();
    expect(restarted.service.capture({
      event: "ade_screen_viewed",
      surface: "desktop",
      properties: { screen: "hub" },
    }).accepted).toBe(true);
    expect(first.messages.at(-1)?.distinctId).toMatch(/^ade_[0-9a-f]{32}$/);
    expect(first.messages.at(-1)?.distinctId).not.toBe(priorIdentity);
    fs.rmSync(first.root, { recursive: true, force: true });
  });

  it("attributes a rolled quota summary to the prior account before switching identities", () => {
    let nowMs = Date.parse("2026-07-13T23:59:00.000Z");
    const first = makeHarness({ now: () => nowMs });
    expect(first.service.identifyAccount("account_one").accepted).toBe(true);
    const priorIdentity = first.messages[0]?.distinctId;
    const statePath = path.join(first.root, "analytics.json");
    const persisted = JSON.parse(fs.readFileSync(statePath, "utf8")) as {
      quota: { accepted: number; dropped: number };
    };
    persisted.quota.accepted = 5;
    persisted.quota.dropped = 2;
    fs.writeFileSync(statePath, `${JSON.stringify(persisted)}\n`);

    nowMs = Date.parse("2026-07-14T00:01:00.000Z");
    const restarted = makeHarness({
      root: first.root,
      messages: first.messages,
      now: () => nowMs,
    });
    expect(restarted.service.identifyAccount("account_two")).toEqual({
      accepted: true,
      reason: "accepted",
    });

    expect(first.messages[1]).toMatchObject({
      event: "ade_analytics_budget",
      distinctId: priorIdentity,
      properties: {
        sent_count: 5,
        dropped_count: 2,
      },
    });
    expect(first.messages[2]).toMatchObject({
      event: "$identify",
    });
    expect(first.messages[2]?.distinctId).not.toBe(priorIdentity);
    fs.rmSync(first.root, { recursive: true, force: true });
  });

  it("normalizes persisted identify quotas and rejects timestamps outside the active minute", () => {
    const nowMs = Date.parse("2026-07-13T12:00:00.000Z");
    const first = makeHarness({ now: () => nowMs });
    first.service.capture({ event: "ade_app_opened", surface: "desktop" });
    const statePath = path.join(first.root, "analytics.json");
    const state = JSON.parse(fs.readFileSync(statePath, "utf8")) as {
      quota: {
        identifyAccepted: number;
        identifyMinuteWindow: number[];
      };
    };
    state.quota.identifyAccepted = 1;
    state.quota.identifyMinuteWindow = [
      nowMs - 60_001,
      nowMs - 30_000,
      nowMs,
      nowMs + 60_001,
      Number.POSITIVE_INFINITY,
    ];
    fs.writeFileSync(statePath, `${JSON.stringify(state)}\n`);

    const minuteLimited = makeHarness({ root: first.root, now: () => nowMs });
    expect(minuteLimited.service.identifyAccount("user_minute_limited")).toEqual({
      accepted: false,
      reason: "rate_limited",
    });
    const minuteState = JSON.parse(fs.readFileSync(statePath, "utf8")) as typeof state;
    expect(minuteState.quota.identifyMinuteWindow).toEqual([nowMs - 30_000, nowMs]);

    minuteState.quota.identifyAccepted = 999;
    minuteState.quota.identifyMinuteWindow = [];
    fs.writeFileSync(statePath, `${JSON.stringify(minuteState)}\n`);
    const dailyLimited = makeHarness({ root: first.root, now: () => nowMs });
    expect(dailyLimited.service.identifyAccount("user_daily_limited")).toEqual({
      accepted: false,
      reason: "daily_budget",
    });
    const dailyState = JSON.parse(fs.readFileSync(statePath, "utf8")) as typeof state;
    expect(dailyState.quota.identifyAccepted).toBe(3);
    fs.rmSync(first.root, { recursive: true, force: true });
  });

  it("rejects personal keys and invalid explicit ingestion hosts", () => {
    const personalKey = makeHarness({ token: "phx_personal_admin_key" });
    expect(personalKey.service.capture({ event: "ade_app_opened", surface: "desktop" })).toEqual({
      accepted: false,
      reason: "not_configured",
    });
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ade-product-analytics-host-"));
    const service = createProductAnalyticsService({
      stateFilePath: path.join(root, "analytics.json"),
      logger: { debug: vi.fn(), warn: vi.fn() } as never,
      runtimeMode: "test_harness",
      projectToken: "phc_test_project_token",
      host: "http://not-local.example.com",
    });
    expect(service.capture({ event: "ade_app_opened", surface: "desktop" })).toEqual({
      accepted: false,
      reason: "not_configured",
    });
    fs.rmSync(personalKey.root, { recursive: true, force: true });
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("reports the prior day's budget within the next day's hard cap", async () => {
    let nowMs = Date.parse("2026-07-13T12:00:00.000Z");
    const harness = makeHarness({ now: () => nowMs });
    harness.service.capture({ event: "ade_app_opened", surface: "desktop" });
    await harness.service.shutdown();

    expect(harness.shutdowns).toBe(1);
    expect(harness.messages).toHaveLength(1);
    nowMs += 24 * 60 * 60 * 1_000;
    expect(harness.service.capture({ event: "ade_feature_used", surface: "desktop" }).accepted).toBe(true);
    expect(harness.messages[1]).toMatchObject({
      event: "ade_analytics_budget",
      properties: {
        sent_count: 1,
        dropped_count: 0,
        $process_person_profile: false,
      },
    });
    expect(harness.service.getStatus().acceptedToday).toBe(2);
    fs.rmSync(harness.root, { recursive: true, force: true });
  });
});

function analyticsLogger() {
  return { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
}

function settledAnalytics(captures: ProductAnalyticsCapture[]) {
  return {
    captureInternal(input: ProductAnalyticsCapture) {
      captures.push(input);
      return { accepted: true, reason: "accepted" as const };
    },
  } satisfies Pick<ProductAnalyticsService, "captureInternal">;
}

function settledEvent(overrides: Partial<AgentChatTurnSettledEvent> = {}): AgentChatTurnSettledEvent {
  return {
    sessionId: "session-1",
    turnId: "turn-1",
    status: "completed",
    provider: "codex",
    sessionSurface: "work",
    ...overrides,
  };
}

describe("product analytics producers", () => {
  it("keeps provider/account mutation facts closed, coarse, and dedupe-ready", () => {
    const captures: ProductAnalyticsCapture[] = [];
    const analytics = settledAnalytics(captures);

    providerAccountAnalyticsCapture(analytics, "api")("account_created", "completed", "claude");
    captureApiCredentialAnalytics({
      analytics,
      surface: "desktop",
      action: "credential_stored",
      provider: "anthropic",
    });
    capturePresetAnalytics({
      analytics,
      surface: "desktop",
      action: "preset_deleted",
      provider: "qwen",
    });
    captureResetCreditAnalytics({ analytics, surface: "api", outcome: "no_credit" });
    capturePendingInputDismissedAnalytics({ analytics, surface: "api", provider: "unified" });
    captureFeatureUsedAnalytics({
      analytics,
      surface: "api",
      feature: "proxy",
      action: "start",
      outcome: "completed",
    });
    captureModelPriceAnalytics({ analytics, surface: "api", action: "model_mapping_changed", outcome: "disabled" });

    expect(captures).toHaveLength(7);
    for (const capture of captures) {
      expect(capture.event).toBe("ade_feature_used");
      expect(capture.dedupeKey).toMatch(/^feature:[a-z_]+:[a-z_]+:[a-z_]+(?::[a-z_]+)?$/);
      expect(capture.minimumIntervalMs).toBe(60 * 60_000);
      expect(Object.keys(capture.properties ?? {}).every((key) =>
        ["feature", "action", "outcome", "provider"].includes(key),
      )).toBe(true);
      expect(sanitizeProductAnalyticsProperties("ade_feature_used", capture.properties)).toEqual(capture.properties);
    }

    expect(captures[1]?.properties).toMatchObject({
      feature: "api_credentials",
      action: "credential_stored",
      outcome: "completed",
      provider: "claude",
    });
    expect(captures[2]?.properties).toMatchObject({ provider: "other" });
    expect(captures[4]?.properties).toMatchObject({ provider: "other" });
    expect(coarseProviderFamily("https://private.example/key")).toBe("other");

    const sanitized = sanitizeProductAnalyticsProperties("ade_feature_used", {
      ...captures[0]?.properties,
      email: "person@example.com",
      id: "credential-private-id",
      path: "/Users/private/project",
      url: "https://private.example/key",
      content: "secret prompt",
      key: "sk-secret",
      model: "private-model-id",
    });
    expect(sanitized).toEqual({
      feature: "provider_accounts",
      action: "account_created",
      outcome: "completed",
      provider: "claude",
    });

  });

  it("keeps a Pi turn attributed to Pi instead of dropping it to the catch-all provider", () => {
    const captures: ProductAnalyticsCapture[] = [];
    const analytics = settledAnalytics(captures);

    captureAgentTurnSettledAnalytics({
      analytics,
      projectId: "project-1",
      event: settledEvent({ provider: "pi" }),
    });

    // Pi is a first-class harness; an unlisted value would be sanitized away
    // and its sessions would be invisible in product analytics.
    const settled = captures.find((capture) => capture.event === "ade_work_session_completed");
    expect(settled?.properties).toMatchObject({ feature: "chat", provider: "pi", outcome: "completed" });
    // Prove it survives the public sanitizer, not just the producer.
    expect(sanitizeProductAnalyticsProperties("ade_work_session_completed", {
      feature: "chat",
      provider: "pi",
      outcome: "completed",
      source: "runtime",
    })).toMatchObject({ provider: "pi" });
  });

  /**
   * The capture gesture is a chord: a user whose screen recording permission is
   * off can fire it four times in a row, and that is one product fact rather
   * than four. The producer owns the per-outcome key and the minute window that
   * makes it one — the policy layer above it counts events, not presses.
   */
  it("reports one capture gesture per outcome per minute, and nothing when analytics is off", () => {
    const captures: Array<Record<string, unknown>> = [];
    const service = {
      captureInternal: (input: Record<string, unknown>) => { captures.push(input); },
    } as unknown as ProductAnalyticsService;

    reportCaptureGesture(service, "delivered");
    reportCaptureGesture(service, "failed");
    reportCaptureGesture(service, "too_large");

    expect(captures.map((capture) => capture.dedupeKey)).toEqual([
      "capture_gesture:delivered",
      "capture_gesture:failed",
      "capture_gesture:too_large",
    ]);
    for (const capture of captures) {
      expect(capture.event).toBe("ade_feature_used");
      expect(capture.surface).toBe("desktop");
      expect(capture.minimumIntervalMs).toBe(60_000);
      // No window, title, app, path, or image can ride along: the producer
      // names every property it sends.
      expect(Object.keys(capture.properties as Record<string, unknown>).sort())
        .toEqual(["action", "feature", "outcome"]);
      expect(capture.properties).toMatchObject({ feature: "cto", action: "capture_gesture" });
    }

    // A desktop built without analytics has no service at all, and the gesture
    // still has to deliver its shot.
    expect(() => { reportCaptureGesture(null, "delivered"); }).not.toThrow();
    expect(() => { reportCaptureGesture(undefined, "failed"); }).not.toThrow();
    expect(captures).toHaveLength(3);
  });

  it("keeps the settle reconcile properties through the sanitizer", () => {
    // Both of these were silently dropped when first added: `action` is
    // allowlisted separately from the event's key list, and `count_bucket` was
    // registered in the key list and the value allowlist but never in the
    // string-dispatch set, so it never reached either. The event still shipped,
    // just anonymous — which is worse than not shipping, because the dashboard
    // looks populated.
    expect(sanitizeProductAnalyticsProperties("ade_feature_used", {
      feature: "work",
      action: "settle_remote_write_reconciled",
      outcome: "partial",
      count_bucket: "2_5",
    })).toEqual({
      feature: "work",
      action: "settle_remote_write_reconciled",
      outcome: "partial",
      count_bucket: "2_5",
    });

    // The bucket is still a closed set: a raw count must not slip through and
    // widen the dimension.
    expect(sanitizeProductAnalyticsProperties("ade_feature_used", {
      feature: "work",
      action: "settle_remote_write_reconciled",
      count_bucket: "37",
    })).not.toHaveProperty("count_bucket");
  });

  it("keeps the three auto-resume outcomes through the sanitizer and drops a fourth", () => {
    // `action` is allowlisted separately from the event's key list and every
    // outcome value has its own allowlist, so an unregistered pair ships
    // anonymous rather than not at all — the failure mode the settle-teardown
    // event hit first.
    for (const outcome of ["armed", "resumed", "paused"]) {
      expect(sanitizeProductAnalyticsProperties("ade_feature_used", {
        feature: "work",
        action: "auto_resume",
        outcome,
        provider: "claude",
      })).toEqual({ feature: "work", action: "auto_resume", outcome, provider: "claude" });
    }

    // The set is closed at three. A fourth transition cannot be added by
    // spelling it at a call site.
    expect(sanitizeProductAnalyticsProperties("ade_feature_used", {
      feature: "work",
      action: "auto_resume",
      outcome: "rescheduled",
    })).not.toHaveProperty("outcome");
  });

  it("keeps both iOS live-view backends and nothing that identifies the machine", () => {
    // `tool_ios` says the pane was opened. Only the backend id says whether the
    // simulator is on this Mac, and that is the question the host-encoded
    // backend exists to answer.
    for (const outcome of ["backend_window", "backend_host_encoded"]) {
      expect(sanitizeProductAnalyticsProperties("ade_feature_used", {
        feature: "work",
        action: "ios_live_view",
        outcome,
        source: "renderer_route",
      })).toEqual({ feature: "work", action: "ios_live_view", outcome, source: "renderer_route" });
    }

    // A third backend has to be registered here deliberately.
    expect(sanitizeProductAnalyticsProperties("ade_feature_used", {
      feature: "work",
      action: "ios_live_view",
      outcome: "backend_mjpeg",
    })).not.toHaveProperty("outcome");

    // The stream's address carries its own access token and the machine it runs
    // on. Neither is on `ade_feature_used`'s key list, so neither can ride along
    // even when a caller sets it.
    expect(sanitizeProductAnalyticsProperties("ade_feature_used", {
      feature: "work",
      action: "ios_live_view",
      outcome: "backend_host_encoded",
      source: "renderer_route",
      stream_url: "http://127.0.0.1:61552/ios-simulator-video?token=deadbeef",
      machine_name: "mac-mini",
      device_udid: "793AEBB6-AC91-4B87-8323-992BC0B455F7",
    })).toEqual({
      feature: "work",
      action: "ios_live_view",
      outcome: "backend_host_encoded",
      source: "renderer_route",
    });
  });

  it.each(["compaction", "compact_first"])("keeps the %s fact coarse: outcome and mode survive, compaction details do not", (action) => {
    for (const [outcome, mode] of [["completed", "manual"], ["failed", "automatic"]] as const) {
      expect(sanitizeProductAnalyticsProperties("ade_feature_used", {
        feature: "chat",
        action,
        outcome,
        mode,
        provider: "claude",
        source: "runtime",
        // Token counts, the summary, the failure text and the account are the
        // whole risk; none of them is on the key list.
        pre_tokens: 481636,
        post_tokens: 6225,
        summary: "Red. Blue. Green.",
        fail_detail: "You've hit your weekly limit",
        account_label: "Work",
      })).toEqual({ feature: "chat", action, outcome, mode, provider: "claude", source: "runtime" });
    }
    // An unlisted trigger spelling is dropped, not widened.
    expect(sanitizeProductAnalyticsProperties("ade_feature_used", {
      feature: "chat",
      action,
      mode: "ade_fallback",
    })).not.toHaveProperty("mode");
  });

  it("keeps the five handoff-replay outcomes and nothing that names the chat", () => {
    // The funnel only answers "does a handoff carry the conversation?" if all
    // five ends survive the sanitizer under one filter.
    for (const outcome of ["fit", "truncated", "refused", "retried", "gave_up"]) {
      expect(sanitizeProductAnalyticsProperties("ade_feature_used", {
        feature: "chat",
        action: "handoff_replay",
        outcome,
        provider: "claude",
        source: "runtime",
      })).toEqual({
        feature: "chat",
        action: "handoff_replay",
        outcome,
        provider: "claude",
        source: "runtime",
      });
    }

    // A sixth spelling is dropped, not widened.
    expect(sanitizeProductAnalyticsProperties("ade_feature_used", {
      feature: "chat",
      action: "handoff_replay",
      outcome: "halved",
    })).not.toHaveProperty("outcome");

    // The transcript is the whole risk here: the model it went to, how many
    // turns survived, how much of the window they took, and the text itself are
    // all off the key list, so none of them can ride along.
    expect(sanitizeProductAnalyticsProperties("ade_feature_used", {
      feature: "chat",
      action: "handoff_replay",
      outcome: "truncated",
      provider: "claude",
      source: "runtime",
      model: "claude-opus-5",
      kept_turn_count: 41,
      turn_count: 118,
      share_bucket: "half",
      replay_text: "[user]\nthe whole conversation",
      target_session_id: "chat-9f2a",
    })).toEqual({
      feature: "chat",
      action: "handoff_replay",
      outcome: "truncated",
      provider: "claude",
      source: "runtime",
    });
  });

  it("keeps the Mac Desktop and user-browser outcomes and drops anything that identifies the screen or tab", () => {
    expect(sanitizeProductAnalyticsProperties("ade_feature_used", {
      feature: "work",
      action: "user_browser",
      outcome: "started",
      browser: "chrome",
      machine: "Arul's Mac Studio",
      tab_title: "Payments",
      url: "https://dashboard.stripe.com/payments",
      chat_session_id: "chat-1",
    })).toEqual({ feature: "work", action: "user_browser", outcome: "started" });

    for (const outcome of ["started", "agent_drove", "recorded"]) {
      expect(sanitizeProductAnalyticsProperties("ade_feature_used", {
        feature: "work",
        action: "mac_desktop",
        outcome,
      })).toEqual({ feature: "work", action: "mac_desktop", outcome });
    }

    expect(sanitizeProductAnalyticsProperties("ade_feature_used", {
      feature: "work",
      action: "mac_desktop",
      outcome: "watched",
    })).not.toHaveProperty("outcome");

    // The Apple panel's facts: its closed outcomes, and nothing about the
    // runtime, the device, the pose, or the lane crosses with them.
    for (const outcome of APPLE_DEVICE_ANALYTICS_OUTCOMES) {
      expect(sanitizeProductAnalyticsProperties("ade_feature_used", {
        feature: "work",
        action: "apple_device",
        outcome,
        runtime: "iOS 27.1",
        device_name: "Arul's iPhone Duo",
        udid: "6FE1A071-D75C-46B1-9BED-DFCD5EDBBE2B",
        angle: 135,
        lane_id: "lane-1",
      })).toEqual({ feature: "work", action: "apple_device", outcome });
    }
    expect(sanitizeProductAnalyticsProperties("ade_feature_used", {
      feature: "work",
      action: "apple_device",
      outcome: "duo_unfolded_to_135",
    })).not.toHaveProperty("outcome");
    // The Android panel's facts, the same way: no SDK path, AVD, package or lane.
    for (const outcome of ANDROID_DEVICE_ANALYTICS_OUTCOMES) {
      expect(sanitizeProductAnalyticsProperties("ade_feature_used", {
        feature: "work",
        action: "android_device",
        outcome,
        sdk_root: "/Volumes/Dev/Android/Sdk",
        avd_name: "ade_2b899d04_medium_phone",
        package_name: "com.example.app",
        lane_id: "lane-1",
      })).toEqual({ feature: "work", action: "android_device", outcome });
    }
    expect(sanitizeProductAnalyticsProperties("ade_feature_used", {
      feature: "work",
      action: "android_device",
      outcome: "apk_com.example.app",
    })).not.toHaveProperty("outcome");

    expect(sanitizeProductAnalyticsProperties("ade_feature_used", {
      feature: "work",
      action: "mac_desktop",
      outcome: "started",
      lane_id: "lane-1",
      chat_session_id: "chat-1",
      app_name: "TextEdit",
      path: "/tmp/clip.mp4",
      window_title: "Untitled",
      error: "the encoder failed",
    })).toEqual({
      feature: "work",
      action: "mac_desktop",
      outcome: "started",
    });
  });

  it("keeps the two Work Focus modes through the sanitizer and nothing else", () => {
    for (const outcome of ["mode_focus", "mode_focus_grid"]) {
      expect(sanitizeProductAnalyticsProperties("ade_feature_used", {
        feature: "work",
        action: "focus_mode",
        outcome,
        source: "renderer_route",
      })).toEqual({ feature: "work", action: "focus_mode", outcome, source: "renderer_route" });
    }
    // A third mode, or anything about what the grid shows, does not cross.
    expect(sanitizeProductAnalyticsProperties("ade_feature_used", {
      feature: "work",
      action: "focus_mode",
      outcome: "mode_focus_board",
      waiting_count: 7,
      lane_id: "lane-1",
    })).toEqual({ feature: "work", action: "focus_mode" });
  });

  it("keeps the ADE Cloud box actions, ready-machine outcomes and cloud sign-in providers through the sanitizer and nothing else", () => {
    for (const outcome of ["box_sleep", "box_wake", "box_resize", "box_backup", "box_delete", "box_set_sleep", "box_copy", "box_move", "box_reconnect", "box_push_all_work"]) {
      expect(sanitizeProductAnalyticsProperties("ade_feature_used", {
        feature: "connections",
        action: "cloud_machine_action",
        outcome,
        instance_id: "zodqsue74s",
        price: "0.8¢ an hour",
      })).toEqual({ feature: "connections", action: "cloud_machine_action", outcome });
    }
    for (const outcome of ["plan_checkout", "plan_portal", "extra_on", "extra_off"]) {
      expect(sanitizeProductAnalyticsProperties("ade_feature_used", {
        feature: "connections",
        action: "cloud_plan",
        outcome,
        amount: "$5",
      })).toEqual({ feature: "connections", action: "cloud_plan", outcome });
    }
    for (const { id } of CLOUD_SIGN_INS) {
      expect(sanitizeProductAnalyticsProperties("ade_feature_used", {
        feature: "connections",
        action: "cloud_sign_in",
        outcome: `signin_${id}`,
        key: "not-a-real-key",
        env: "OPENAI_API_KEY",
      })).toEqual({ feature: "connections", action: "cloud_sign_in", outcome: `signin_${id}` });
    }
    // An action that is not a box action does not cross as an outcome.
    expect(sanitizeProductAnalyticsProperties("ade_feature_used", {
      feature: "connections",
      action: "cloud_machine_action",
      outcome: "box_rename",
    })).toEqual({ feature: "connections", action: "cloud_machine_action" });
  });

  it("keeps the issue-created tracker through the sanitizer and nothing about the issue", () => {
    for (const outcome of ["tracker_linear", "tracker_github", "tracker_jira"]) {
      expect(sanitizeProductAnalyticsProperties("ade_feature_used", {
        feature: "issues",
        action: "issue_created",
        outcome,
        source: "renderer_route",
      })).toEqual({ feature: "issues", action: "issue_created", outcome, source: "renderer_route" });
    }
    // Another tracker, the repository, the title, or the issue's number does not cross.
    expect(sanitizeProductAnalyticsProperties("ade_feature_used", {
      feature: "issues",
      action: "issue_created",
      outcome: "tracker_asana",
      repo: "arul28/ADE",
      title: "Crash on launch",
      issue_number: 1520,
    })).toEqual({ feature: "issues", action: "issue_created" });
    // The Display menu fact keeps which control changed and nothing it was set to.
    for (const outcome of ["display_grouping", "display_ordering", "display_nesting", "display_fields", "display_completed", "display_hidden_groups"]) {
      expect(sanitizeProductAnalyticsProperties("ade_feature_used", {
        feature: "issues",
        action: "issue_display_changed",
        outcome,
        source: "renderer_route",
      })).toEqual({ feature: "issues", action: "issue_display_changed", outcome, source: "renderer_route" });
    }
    expect(sanitizeProductAnalyticsProperties("ade_feature_used", {
      feature: "issues",
      action: "issue_display_changed",
      outcome: "display_priority",
      grouping: "priority",
      team: "ADE",
    })).toEqual({ feature: "issues", action: "issue_display_changed" });
  });

  it.each([
    ["tab_opened", "tab_browser"],
    ["tab_opened", "tab_music"],
    ["widget_added", "widget_now_playing"],
    ["widget_added", "widget_tips"],
    ["widget_added", "widget_clipboard"],
    ["music_connected", "completed"],
    ["music_connected", "cancelled"],
    ["music_connected", "failed"],
  ])("keeps the dev home's %s %s fact and nothing about what was opened", (action, outcome) => {
    expect(sanitizeProductAnalyticsProperties("ade_feature_used", {
      feature: "home",
      action,
      outcome,
      source: "renderer_route",
      // None of these is on `ade_feature_used`'s key list.
      url: "https://music.example.test/song",
      widget_settings: "Lisbon",
    })).toEqual({ feature: "home", action, outcome, source: "renderer_route" });
    // A tab or widget nobody registered is dropped, not widened.
    expect(sanitizeProductAnalyticsProperties("ade_feature_used", {
      feature: "home",
      action,
      outcome: `${outcome.split("_")[0]}_spreadsheet`,
    })).toEqual({ feature: "home", action });
  });

  it.each([
    "chat_shortcut",
    "chat_palette",
    "chat_palette_hit",
    "diff_shortcut",
  ])("keeps the find-opened outcome %s and nothing about the query, chat, or diff", (outcome) => {
    expect(sanitizeProductAnalyticsProperties("ade_feature_used", {
      feature: "find",
      action: "find_opened",
      outcome,
      source: "renderer_route",
      // None of these is on `ade_feature_used`'s key list.
      query: "the words typed",
      chat_id: "chat-1",
      match_count: 12,
    })).toEqual({ feature: "find", action: "find_opened", outcome, source: "renderer_route" });
    // An outcome nobody registered is dropped, not widened.
    expect(sanitizeProductAnalyticsProperties("ade_feature_used", {
      feature: "find",
      action: "find_opened",
      outcome: "find_query_text",
    })).toEqual({ feature: "find", action: "find_opened" });
  });

  it.each([
    ["browser", "tab_kept", "completed"],
    ["browser", "remote_tab_watched", "completed"],
    ["browser", "remote_tab_controlled", "completed"],
    ["lanes", "template_setup_started", "from_banner"],
    ["lanes", "template_setup_started", "from_settings"],
    ["lanes", "template_suggestion_hidden", "completed"],
    ["lanes", "deps_update_started", "completed"],
    ["lanes", "deps_update_started", "failed"],
    ["lanes", "branch_pattern_changed", "pattern_ade"],
    ["lanes", "branch_pattern_changed", "pattern_user"],
    ["lanes", "branch_pattern_changed", "pattern_none"],
    ["lanes", "branch_pattern_changed", "pattern_custom"],
    ["lanes", "start_default_changed", "start_default"],
    ["lanes", "start_default_changed", "start_primary"],
    ["lanes", "start_default_changed", "start_branch"],
    ["lanes", "branch_renamed", "completed"],
    ["lanes", "branch_renamed", "failed"],
    ["lanes", "auto_archive_changed", "enabled"],
    ["lanes", "auto_free_up_changed", "disabled"],
    ["lanes", "auto_delete_changed", "enabled"],
    ["lanes", "space_freed", "completed"],
    ["lanes", "space_freed", "failed"],
    ["lanes", "deleted_lane_restored", "completed"],
    ["lanes", "deleted_lane_restored", "failed"],
    ["star_prompt", "star_prompt_shown", "prompt_first"],
    ["star_prompt", "star_prompt_clicked", "prompt_second"],
    ["star_prompt", "star_prompt_dismissed", "prompt_first"],
    ["star_prompt", "repo_starred", "prompt_second"],
    ["chat", "provider_sign_in", "completed"],
    ["chat", "provider_sign_in", "cancelled"],
    ["chat", "provider_sign_in", "failed"],
  ])("keeps the renderer fact %s / %s / %s unchanged and nothing private", (feature, action, outcome) => {
    expect(sanitizeProductAnalyticsProperties("ade_feature_used", {
      feature,
      action,
      outcome,
      source: "renderer_route",
      lane: "private-lane-name",
      path: "/private/project",
      manager: "npm",
      error: "private error text",
    })).toEqual({ feature, action, outcome, source: "renderer_route" });
  });

  it.each([
    ["lanes", "template_setup_started"],
    ["lanes", "template_suggestion_hidden"],
    ["lanes", "deps_update_started"],
    ["lanes", "branch_pattern_changed"],
    ["lanes", "start_default_changed"],
    ["star_prompt", "star_prompt_shown"],
  ])(
    "drops an unknown outcome for renderer fact %s / %s",
    (feature, action) => {
      expect(sanitizeProductAnalyticsProperties("ade_feature_used", {
        feature,
        action,
        outcome: "private_template_name",
        source: "renderer_route",
      })).toEqual({ feature, action, source: "renderer_route" });
    },
  );

  it("keeps every Work tool id through the sanitizer and nothing that is not one", () => {
    // The pane is a picker plus one active tool, so the closed id set IS the
    // dimension. `WORK_TOOL_IDS` is the source of truth; a tool added there and
    // not to the allowlist ships anonymous, which is the failure this pins.
    for (const tool of WORK_TOOL_IDS) {
      const outcome = `tool_${tool.replace(/-/g, "_")}`;
      expect(sanitizeProductAnalyticsProperties("ade_feature_used", {
        feature: "work",
        action: "tool_opened",
        outcome,
        source: "renderer_route",
      })).toEqual({ feature: "work", action: "tool_opened", outcome, source: "renderer_route" });
    }

    // A tool outside the catalogue has to be registered deliberately, and
    // nothing that identifies the work — a lane, a project, a tab — can ride along.
    expect(sanitizeProductAnalyticsProperties("ade_feature_used", {
      feature: "work",
      action: "tool_opened",
      outcome: "tool_notebook",
    })).not.toHaveProperty("outcome");
    expect([...WORK_TOOL_IDS] as string[]).toContain("pr");
    expect(sanitizeProductAnalyticsProperties("ade_feature_used", {
      feature: "work",
      action: "tool_opened",
      outcome: "tool_browser",
      // Not on `ade_feature_used`'s key list at all.
      lane_id: "lane-1",
      url: "https://intranet.example.test/",
    })).toEqual({
      feature: "work",
      action: "tool_opened",
      outcome: "tool_browser",
    });
  });

  it("keeps the Report-issue outcome through the sanitizer and nothing else", () => {
    // "Report issue" is the one control on ADE's error screens, so the only
    // product question is whether pressing it reaches GitHub. `action` is
    // allowlisted separately from the event's key list, so a new coarse action
    // that is not registered ships anonymous rather than not at all.
    expect(sanitizeProductAnalyticsProperties("ade_feature_used", {
      feature: "connections",
      action: "issue_report",
      outcome: "opened",
    })).toEqual({ feature: "connections", action: "issue_report", outcome: "opened" });

    expect(sanitizeProductAnalyticsProperties("ade_feature_used", {
      feature: "connections",
      action: "issue_report",
      outcome: "failed",
    })).toMatchObject({ outcome: "failed" });

    // The report itself, the screen it came from and the install id it carries
    // are for the local file and the clipboard. None of them may ride along on
    // the event, whether they arrive under a known key or an invented one.
    const leaky = sanitizeProductAnalyticsProperties("ade_feature_used", {
      feature: "connections",
      action: "issue_report",
      outcome: "opened",
      surface: "project_recovery",
      code: "db_integrity",
      install_id: "ade_0123456789abcdef0123456789abcdef",
      headline: "ADE couldn't open /Users/ada/photon",
    });
    expect(leaky).toEqual({ feature: "connections", action: "issue_report", outcome: "opened" });

    // An outcome outside the closed set is dropped, not passed through.
    expect(sanitizeProductAnalyticsProperties("ade_feature_used", {
      feature: "connections",
      action: "issue_report",
      outcome: "ENOSPC: no space left on device",
    })).not.toHaveProperty("outcome");
  });

  it("keeps only the three coarse outcomes of an automatic diagnostic send", () => {
    // Auto-send answers one question: does the thing that fires without anyone
    // asking actually go, get held back by its own budget, or fail. The failure
    // code that triggered it, the surface, the upload reference and the saved
    // report path are the local artifact and the toast — never the event.
    for (const outcome of ["completed", "skipped_budget", "failed"]) {
      expect(sanitizeProductAnalyticsProperties("ade_feature_used", {
        feature: "connections",
        action: "auto_sent",
        outcome,
      })).toEqual({ feature: "connections", action: "auto_sent", outcome });
    }

    const leaky = sanitizeProductAnalyticsProperties("ade_feature_used", {
      feature: "connections",
      action: "auto_sent",
      outcome: "completed",
      code: "brain_crash_looping",
      surface: "project_recovery",
      reference: "abcd1234",
      report_path: "/Users/ada/Library/Application Support/ADE/diagnostic-reports/x.md",
    });
    expect(leaky).toEqual({ feature: "connections", action: "auto_sent", outcome: "completed" });
  });

  it("maps automation completion and failed chat turns into canonical bounded outcomes", () => {
    const captures: ProductAnalyticsCapture[] = [];
    const analytics = settledAnalytics(captures);

    captureAgentTurnSettledAnalytics({
      analytics,
      projectId: "project-1",
      event: settledEvent({ sessionSurface: "automation" }),
    });
    captureAgentTurnSettledAnalytics({
      analytics,
      projectId: "project-1",
      event: settledEvent({ status: "failed", sessionId: "session-2", errorCategory: "rate_limit" }),
    });

    // Each turn also sends one content-free `$ai_generation`; the session
    // facts below are the rest.
    const generations = captures.filter((capture) => capture.event === "$ai_generation");
    expect(generations.map((capture) => [capture.sessionId, capture.aiGeneration?.feature, capture.aiGeneration?.status]))
      .toEqual([["session-1", "automations", "completed"], ["session-2", "chat", "failed"]]);
    captures.splice(0, captures.length, ...captures.filter((capture) => capture.event !== "$ai_generation"));
    expect(captures).toHaveLength(5);
    expect(captures[0]).toEqual({
      event: "ade_work_session_completed",
      surface: "api",
      projectId: "project-1",
      sessionId: "session-1",
      dedupeKey: "session-first-turn-settled:session-1",
      minimumIntervalMs: 31 * 24 * 60 * 60_000,
      properties: {
        feature: "automations",
        outcome: "completed",
        provider: "codex",
        source: "runtime",
        trigger: "automation",
      },
    });
    expect(captures[1]).toEqual({
      event: "ade_app_installed",
      surface: "api",
      properties: { install_source: "unknown" },
    });
    expect(captures[2]).toMatchObject({
      event: "ade_activated",
      properties: { trigger: "work_session_completed" },
    });
    expect(captures[3]).toMatchObject({
      event: "ade_work_session_completed",
      properties: { feature: "chat", outcome: "failure" },
    });
    expect(captures[4]).toMatchObject({
      event: "ade_error",
      sessionId: "session-2",
      properties: { feature: "chat", error_kind: "rate_limit", recoverable: true },
    });
    // The bucket survives the sanitizer instead of becoming `other`.
    expect(sanitizeProductAnalyticsProperties("ade_error", captures[4]!.properties).error_kind).toBe("rate_limit");
  });

  it("emits bounded daily aggregates without operational identifiers", () => {
    const captured: Array<Parameters<ProductAnalyticsService["captureInternal"]>[0]> = [];
    const captureInternal = vi.fn((input: Parameters<ProductAnalyticsService["captureInternal"]>[0]) => {
      captured.push(input);
      return { accepted: true, reason: "accepted" as const };
    });
    const analytics = { captureInternal } as unknown as ProductAnalyticsService;
    const stats = {
      generatedAt: "2026-07-13T12:00:00.000Z",
      summary: {
        totalInteractions: 12,
        chatSessions: 3,
        terminalSessions: 2,
        activeLanes: 4,
        commitsCreated: 5,
        pushOperations: 2,
        prLandings: 1,
        filesChanged: 18,
        trackedAdeTokens: 42_000,
        trackedAdeCalls: 8,
        trackedAdeDurationMs: 60_000,
      },
      clients: [{ client: "desktop", interactions: 9, sessions: 3, activeDays: 1 }],
      providers: [{ provider: "OpenAI", totalTokens: 42_000, inputTokens: 30_000, outputTokens: 12_000 }],
      adeProviders: [
        { provider: "OpenAI", totalTokens: 40_000, inputTokens: 29_000, outputTokens: 11_000 },
        { provider: "Claude", totalTokens: 2_000, inputTokens: 1_000, outputTokens: 1_000 },
      ],
      models: [{
        provider: "OpenAI",
        model: "GPT 5",
        totalTokens: 42_000,
        inputTokens: 30_000,
        outputTokens: 12_000,
        calls: 8,
      }],
      adeModels: [{
        provider: "OpenAI",
        model: "GPT 5",
        totalTokens: 42_000,
        inputTokens: 30_000,
        outputTokens: 12_000,
        calls: 8,
      }],
    } as unknown as AdeUsageStats;

    expect(captureDailyUsageAnalytics({
      analytics,
      stats,
      projectId: "/private/project/path",
    })).toBe(3);
    expect(captureInternal).toHaveBeenCalledTimes(3);
    expect(captureInternal).toHaveBeenCalledWith(expect.objectContaining({
      event: "ade_daily_usage_summary",
      surface: "api",
      properties: expect.objectContaining({ summary_kind: "overall", provider_count: 2, model_count: 1 }),
    }));
    expect(captureInternal).toHaveBeenCalledWith(expect.objectContaining({
      event: "ade_daily_usage_summary",
      surface: "api",
      properties: expect.objectContaining({ summary_kind: "provider", provider: "openai" }),
    }));
    expect(captureInternal).toHaveBeenCalledWith(expect.objectContaining({
      properties: expect.objectContaining({ summary_kind: "model", model_family: "gpt_5" }),
    }));
    expect(JSON.stringify(captured.map((input) => input.properties))).not.toContain("/private/project/path");
  });

  it("attributes only a completed non-empty local day", () => {
    const now = new Date(2026, 2, 9, 8, 30, 0, 0);
    const target = completedDailyUsageAnalyticsTarget(now);
    const completedDayStart = localDayOffset(now, -1);
    expect(target?.day).toBe(localDayKey(completedDayStart!));
    expect(localDayKey(target!.occurredAt)).toBe(target?.day);

    const captureInternal = vi.fn(() => ({ accepted: true, reason: "accepted" as const }));
    const analytics = { captureInternal } as unknown as ProductAnalyticsService;
    const nonEmpty = {
      generatedAt: now.toISOString(),
      summary: { totalInteractions: 7 },
      providers: [{ provider: "Claude", totalTokens: 9_000, inputTokens: 6_000, outputTokens: 3_000 }],
      models: [{
        provider: "Claude",
        model: "Claude Sonnet",
        totalTokens: 9_000,
        inputTokens: 6_000,
        outputTokens: 3_000,
        calls: 2,
      }],
    } as unknown as AdeUsageStats;

    expect(captureDailyUsageAnalytics({
      analytics,
      stats: nonEmpty,
      projectId: "project-1",
      reportDay: target!.day,
      occurredAt: target!.occurredAt,
    })).toBe(3);
    expect(captureInternal).toHaveBeenCalledWith(expect.objectContaining({
      occurredAt: target!.occurredAt,
      dedupeKey: `daily-usage:project-1:${target!.day}:provider:claude`,
    }));

    captureInternal.mockClear();
    expect(captureDailyUsageAnalytics({
      analytics,
      stats: {
        generatedAt: now.toISOString(),
        summary: { totalInteractions: 0, activeLanes: 4 },
        providers: [],
        models: [],
      } as unknown as AdeUsageStats,
      projectId: "project-1",
      reportDay: target!.day,
      occurredAt: target!.occurredAt,
    })).toBe(0);
    expect(captureInternal).not.toHaveBeenCalled();
  });
});

describe("usage product analytics exporter", () => {
  async function withUsageDb(
    name: string,
    run: (db: AdeDb) => Promise<void>,
  ): Promise<void> {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), name));
    const db = await openFreshKvDb(path.join(root, "ade.db"), analyticsLogger() as never);
    try {
      await run(db);
    } finally {
      db.close();
      fs.rmSync(root, { recursive: true, force: true });
    }
  }

  it("exports persisted actions once and derives a bounded work-session start", async () => {
    await withUsageDb("ade-analytics-export-", async (db) => {
      recordUsageInteraction(db, {
        projectId: "project-private",
        client: "desktop",
        action: "chat.send",
        sessionId: "session-private",
        occurredAt: "2026-07-13T12:00:00.000Z",
      });
      recordUsageInteraction(db, {
        projectId: "project-private",
        client: "cli",
        action: "work.startCliSession",
        sessionId: "session-cli",
        occurredAt: "2026-07-13T12:01:00.000Z",
      });
      const captures: Array<Record<string, unknown>> = [];
      const analytics = {
        getExportConsentSince: () => "2026-07-13T00:00:00.000Z",
        capture: (event: Record<string, unknown>) => {
          captures.push(event);
          return event.event === "ade_feature_used" && event.sessionId === "session-cli"
            ? { accepted: false, reason: "daily_budget" }
            : { accepted: true, reason: "accepted" };
        },
        captureInternal: (event: Record<string, unknown>) => {
          captures.push(event);
          return { accepted: true, reason: "accepted" };
        },
        flush: vi.fn(async () => true),
      } as unknown as ProductAnalyticsService;
      const exporter = createUsageProductAnalyticsExporter({
        db,
        analytics,
        logger: analyticsLogger() as never,
        now: () => Date.parse("2026-07-13T12:02:00.000Z"),
      });

      await expect(exporter.runOnce()).resolves.toBe(2);
      expect(captures).toHaveLength(4);
      expect(captures[0]).toMatchObject({
        event: "ade_feature_used",
        surface: "desktop",
        projectId: "project-private",
        properties: { feature: "chat", action: "chat.send", outcome: "success", source: "mutation" },
      });
      expect(captures[2]).toMatchObject({
        event: "ade_work_session_started",
        surface: "cli",
        properties: { feature: "cli", outcome: "started" },
      });
      // An agent CLI has no turns ADE sees, so its start is the activation.
      expect(captures[3]).toMatchObject({
        event: "ade_activated",
        surface: "cli",
        properties: { trigger: "cli_session_started" },
      });
      expect(analytics.flush).toHaveBeenCalledTimes(1);
      expect(db.get<{ count: number }>(
        "select count(*) as count from usage_events where analytics_exported_at is not null",
      )?.count).toBe(2);
    });
  });

  it("does not re-spend quota after a transport flush failure", async () => {
    await withUsageDb("ade-analytics-retry-", async (db) => {
      recordUsageInteraction(db, {
        projectId: "project",
        client: "cli",
        action: "git.commit",
        occurredAt: "2026-07-13T12:00:00.000Z",
      });
      const capture = vi.fn(() => ({ accepted: true, reason: "accepted" }));
      const analytics = {
        getExportConsentSince: () => "2026-07-13T00:00:00.000Z",
        capture,
        flush: vi.fn().mockRejectedValueOnce(new Error("network unavailable")),
      } as unknown as ProductAnalyticsService;
      const exporter = createUsageProductAnalyticsExporter({
        db,
        analytics,
        logger: analyticsLogger() as never,
        now: () => Date.parse("2026-07-13T12:02:00.000Z"),
      });

      await expect(exporter.runOnce()).resolves.toBe(0);
      await expect(exporter.runOnce()).resolves.toBe(0);
      expect(capture).toHaveBeenCalledTimes(1);
      expect(db.get<{ count: number }>(
        "select count(*) as count from usage_events where analytics_exported_at is null",
      )?.count).toBe(0);
    });
  });

  it("does not derive successful session completion from cleanup actions", async () => {
    await withUsageDb("ade-analytics-cleanup-", async (db) => {
      for (const [index, action] of ["chat.archive", "chat.delete", "work.stopRuntime"].entries()) {
        recordUsageInteraction(db, {
          projectId: "project",
          client: "desktop",
          action,
          sessionId: `session-${index}`,
          occurredAt: `2026-07-13T12:0${index}:00.000Z`,
        });
      }
      const captures: Array<Record<string, unknown>> = [];
      const analytics = {
        getExportConsentSince: () => "2026-07-13T00:00:00.000Z",
        capture: (event: Record<string, unknown>) => {
          captures.push(event);
          return { accepted: true, reason: "accepted" };
        },
        flush: vi.fn(async () => undefined),
      } as unknown as ProductAnalyticsService;
      const exporter = createUsageProductAnalyticsExporter({
        db,
        analytics,
        logger: analyticsLogger() as never,
        now: () => Date.parse("2026-07-13T12:05:00.000Z"),
      });

      await expect(exporter.runOnce()).resolves.toBe(3);
      expect(captures).toHaveLength(3);
      expect(captures.every((event) => event.event === "ade_feature_used")).toBe(true);
    });
  });

  it("finalizes rows suppressed by consent or the hard budget", async () => {
    await withUsageDb("ade-analytics-suppressed-", async (db) => {
      recordUsageInteraction(db, {
        projectId: "project",
        client: "desktop",
        action: "chat.send",
        occurredAt: "2026-07-13T10:00:00.000Z",
      });
      recordUsageInteraction(db, {
        projectId: "project",
        client: "desktop",
        action: "lanes.create",
        occurredAt: "2026-07-13T12:01:00.000Z",
      });
      const capture = vi.fn(() => ({ accepted: false, reason: "daily_budget" }));
      const analytics = {
        getExportConsentSince: () => "2026-07-13T12:00:00.000Z",
        capture,
        flush: vi.fn(async () => true),
      } as unknown as ProductAnalyticsService;
      const exporter = createUsageProductAnalyticsExporter({
        db,
        analytics,
        logger: analyticsLogger() as never,
        now: () => Date.parse("2026-07-13T12:05:00.000Z"),
      });

      await expect(exporter.runOnce()).resolves.toBe(0);
      expect(capture).toHaveBeenCalledTimes(1);
      expect(analytics.flush).not.toHaveBeenCalled();
      expect(db.all<{ value: string }>(
        "select analytics_exported_at as value from usage_events order by occurred_at",
      ).map((row) => row.value)).toEqual(["suppressed:opt_out", "suppressed:daily_budget"]);
    });
  });
});
