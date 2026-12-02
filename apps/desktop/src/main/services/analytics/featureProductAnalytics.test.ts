import { describe, expect, it, vi } from "vitest";
import { sanitizeProductAnalyticsProperties } from "./productAnalyticsPolicy";
import {
  captureMcpServerSignInAnalytics,
  capturePasswordsAnalytics,
  captureChatAccountSwitchedAnalytics,
  captureFallbackChainAnalytics,
  captureFeatureUsedAnalytics,
  captureNewLaneLaunchAnalytics,
  captureSecretRequestedAnalytics,
  captureAgentCardAnalytics,
  captureSessionImportAnalytics,
  captureWebhookUrlCreatedAnalytics,
  captureAutomationRunOnChangedAnalytics,
  captureAutomationTestAnalytics,
  captureProviderAccountSettingsChange,
  providerAccountAnalyticsCapture,
  coarseProviderFamily,
  type FeatureAnalytics,
  captureNotificationSentAnalytics,
} from "./featureProductAnalytics";

function recorder(): { analytics: FeatureAnalytics; captured: Array<Record<string, unknown>> } {
  const captured: Array<Record<string, unknown>> = [];
  return {
    captured,
    analytics: { captureInternal: vi.fn((input) => { captured.push(input as Record<string, unknown>); }) },
  };
}

/**
 * The Accounts panel talks to the provider-instance store over local IPC, not
 * through the ADE actions domain. When only the actions domain captured, the
 * primary UI entry point was invisible in the funnel: every desktop click
 * looked like it never happened. Both paths must capture, each under its own
 * surface, and neither may capture twice for one call.
 */
describe("providerAccountAnalyticsCapture", () => {
  it("captures exactly once per call under the bound surface", () => {
    const { analytics, captured } = recorder();
    const capture = providerAccountAnalyticsCapture(analytics, "desktop");
    capture("account_created", "completed", "codex");
    capture("balance_changed", "enabled", "claude");
    expect(captured).toHaveLength(2);
    expect(captured[0]).toMatchObject({
      event: "ade_feature_used",
      surface: "desktop",
      properties: { feature: "provider_accounts", action: "account_created", outcome: "completed" },
    });
    expect(captured[1]).toMatchObject({
      surface: "desktop",
      properties: { action: "balance_changed", outcome: "enabled" },
    });
  });

  it.each([
    { settings: { subagentPromptCacheTtl: "1h" }, instanceId: "acct-1", action: "subagent_cache_changed", outcome: "enabled" },
    { settings: { subagentPromptCacheTtl: null }, instanceId: "acct-1", action: "subagent_cache_changed", outcome: "disabled" },
    { settings: { mainPromptCacheTtl: "5m" }, instanceId: "acct-1", action: "main_cache_changed", outcome: "enabled" },
    { settings: { mainPromptCacheTtl: null }, instanceId: "acct-1", action: "main_cache_changed", outcome: "disabled" },
    { settings: { onExtraUsage: "stop" }, instanceId: "acct-1", action: "extra_usage_stop_changed", outcome: "enabled" },
    { settings: { onExtraUsage: null }, instanceId: "acct-1", action: "extra_usage_stop_changed", outcome: "disabled" },
    // An account setting with no account changes nothing, so it reports nothing.
    { settings: { onExtraUsage: "stop" }, instanceId: undefined, action: null, outcome: null },
  ])("reports a Claude account setting as $action/$outcome, with values that survive the allowlist", (row) => {
    const { analytics, captured } = recorder();
    captureProviderAccountSettingsChange(providerAccountAnalyticsCapture(analytics, "desktop"), {
      settings: row.settings,
      provider: "claude",
      instanceId: row.instanceId,
    });
    if (row.action === null) {
      expect(captured).toEqual([]);
      return;
    }
    expect(captured).toHaveLength(1);
    const properties = (captured[0] as { properties: Record<string, unknown> }).properties;
    expect(properties).toMatchObject({ feature: "provider_accounts", action: row.action, outcome: row.outcome, provider: "claude" });
    expect(sanitizeProductAnalyticsProperties("ade_feature_used", properties as never)).toEqual(properties);
  });

  it("keeps the actions domain on its own surface", () => {
    const { analytics, captured } = recorder();
    providerAccountAnalyticsCapture(analytics, "api")("default_selected", "completed", "codex");
    expect(captured).toHaveLength(1);
    expect(captured[0]).toMatchObject({ surface: "api" });
  });

  it("coarsens the provider and never carries an account label", () => {
    const { analytics, captured } = recorder();
    providerAccountAnalyticsCapture(analytics, "desktop")(
      "account_removed",
      "completed",
      "Work (EU) \u00b7 anthropic",
    );
    expect((captured[0] as { properties: Record<string, unknown> }).properties.provider).toBe("other");
    expect(JSON.stringify(captured[0])).not.toContain("Work (EU)");
    expect(coarseProviderFamily("anthropic")).toBe("claude");
  });

});

describe("captureNewLaneLaunchAnalytics", () => {
  it("records one coarse outcome per new-lane launch, deduped per outcome and provider family", () => {
    const { analytics, captured } = recorder();
    captureNewLaneLaunchAnalytics({ analytics, surface: "api", outcome: "cancelled", provider: "codex" });
    captureNewLaneLaunchAnalytics({ analytics, surface: "api", outcome: "completed", provider: "muse" });
    expect(captured).toHaveLength(2);
    expect(captured[0]).toMatchObject({
      event: "ade_feature_used",
      surface: "api",
      dedupeKey: "feature:chat:new_lane_launch:cancelled:codex",
      properties: { feature: "chat", action: "new_lane_launch", outcome: "cancelled", provider: "codex" },
    });
    // The allowlist keeps every value: nothing is silently dropped at the boundary.
    const sanitized = sanitizeProductAnalyticsProperties("ade_feature_used", (captured[0] as { properties: Record<string, unknown> }).properties as never);
    expect(sanitized).toMatchObject({ feature: "chat", action: "new_lane_launch", outcome: "cancelled", provider: "codex" });
    // Muse is a closed provider family of its own, not folded into "other".
    const museProperties = (captured[1] as { properties: Record<string, unknown> }).properties;
    expect(captured[1]).toMatchObject({
      dedupeKey: "feature:chat:new_lane_launch:completed:muse",
      properties: { feature: "chat", action: "new_lane_launch", outcome: "completed", provider: "muse" },
    });
    expect(sanitizeProductAnalyticsProperties("ade_feature_used", museProperties as never)).toEqual(museProperties);
    // The daily-usage summary carries the same family through its own allowlist.
    expect(sanitizeProductAnalyticsProperties("ade_daily_usage_summary", { summary_kind: "model", model_family: "muse" } as never))
      .toEqual({ summary_kind: "model", model_family: "muse" });
  });
});

describe("captureFeatureUsedAnalytics", () => {
  it("records one coarse voice start per chat session without preference or transcript data", () => {
    const { analytics, captured } = recorder();
    captureFeatureUsedAnalytics({
      analytics,
      surface: "desktop",
      feature: "chat",
      action: "voice_conversation_started",
      outcome: "completed",
      provider: "anthropic",
      sessionId: "chat-session-private",
    });

    expect(captured).toHaveLength(1);
    expect(captured[0]).toMatchObject({
      event: "ade_feature_used",
      surface: "desktop",
      sessionId: "chat-session-private",
      dedupeKey: "feature:chat:voice_conversation_started:completed:claude:chat-session-private",
      minimumIntervalMs: 60 * 60_000,
      properties: {
        feature: "chat",
        action: "voice_conversation_started",
        outcome: "completed",
        provider: "claude",
      },
    });
    const properties = (captured[0] as { properties: Record<string, unknown> }).properties;
    expect(sanitizeProductAnalyticsProperties("ade_feature_used", properties as never)).toEqual(properties);
    expect(JSON.stringify(properties)).not.toContain("chat-session-private");
  });
});

describe("captureSessionImportAnalytics", () => {
  it("records an account switch with only the provider family, and the allowlist keeps it", () => {
    const { analytics, captured } = recorder();
    captureChatAccountSwitchedAnalytics({ analytics, surface: "api", provider: "codex" });
    expect(captured).toHaveLength(1);
    expect(captured[0]).toMatchObject({
      event: "ade_feature_used",
      dedupeKey: "feature:chat:account_switched:completed:codex",
      properties: { feature: "chat", action: "account_switched", outcome: "completed", provider: "codex" },
    });
    const properties = (captured[0] as { properties: Record<string, unknown> }).properties;
    expect(sanitizeProductAnalyticsProperties("ade_feature_used", properties as never)).toEqual(properties);
  });

  it("records how an external session came in, with only closed values that survive the allowlist", () => {
    const { analytics, captured } = recorder();
    captureSessionImportAnalytics({ analytics, surface: "desktop", target: "chat", mode: "resume", outcome: "completed", provider: "claude" });
    captureSessionImportAnalytics({ analytics, surface: "api", target: "cli", mode: "fork", outcome: "failed", provider: "copilot" });
    expect(captured).toHaveLength(2);
    expect(captured[0]).toMatchObject({
      event: "ade_feature_used",
      surface: "desktop",
      dedupeKey: "feature:work:session_continue_chat:completed:claude",
      properties: { feature: "work", action: "session_continue_chat", outcome: "completed", provider: "claude" },
    });
    // An ACP provider has no family of its own: it is reported as "other".
    expect(captured[1]).toMatchObject({
      properties: { feature: "work", action: "session_copy_cli", outcome: "failed", provider: "other" },
    });
    for (const entry of captured) {
      const properties = (entry as { properties: Record<string, unknown> }).properties;
      expect(sanitizeProductAnalyticsProperties("ade_feature_used", properties as never)).toEqual(properties);
    }
  });
});

describe("webhook, secret-card, provider CLI update, and custom notification analytics", () => {
  it.each([
    ["webhook URL", (analytics: FeatureAnalytics) => captureWebhookUrlCreatedAnalytics({ analytics, surface: "desktop" }), "automations", "webhook_url_created", "completed"],
    ["automation moved to another computer", (analytics: FeatureAnalytics) => captureAutomationRunOnChangedAnalytics({ analytics, surface: "api" }), "automations", "run_on_changed", "completed"],
    ["safe automation test", (analytics: FeatureAnalytics) => captureAutomationTestAnalytics({ analytics, surface: "desktop", mode: "safe", outcome: "completed" }), "automations", "safe_test_started", "completed"],
    ["live automation test failed to start", (analytics: FeatureAnalytics) => captureAutomationTestAnalytics({ analytics, surface: "api", mode: "live", outcome: "failed" }), "automations", "live_test_started", "failed"],
    ["secret saved", (analytics: FeatureAnalytics) => captureSecretRequestedAnalytics({ analytics, surface: "api", outcome: "completed" }), "chat", "secret_requested", "completed"],
    ["secret kept", (analytics: FeatureAnalytics) => captureSecretRequestedAnalytics({ analytics, surface: "api", outcome: "kept" }), "chat", "secret_requested", "kept"],
    ["secret declined", (analytics: FeatureAnalytics) => captureSecretRequestedAnalytics({ analytics, surface: "api", outcome: "cancelled" }), "chat", "secret_requested", "cancelled"],
    ["connect card connected", (analytics: FeatureAnalytics) => captureAgentCardAnalytics({ analytics, surface: "api", card: "connect", outcome: "completed" }), "chat", "connect_requested", "completed"],
    ["MCP server card declined", (analytics: FeatureAnalytics) => captureAgentCardAnalytics({ analytics, surface: "api", card: "mcp_server", outcome: "cancelled" }), "chat", "mcp_server_requested", "cancelled"],
    ["MCP server removal card removed", (analytics: FeatureAnalytics) => captureAgentCardAnalytics({ analytics, surface: "api", card: "mcp_server_remove", outcome: "completed" }), "chat", "mcp_server_remove_requested", "completed"],
    ["computer removal card kept", (analytics: FeatureAnalytics) => captureAgentCardAnalytics({ analytics, surface: "api", card: "machine_removal", outcome: "cancelled" }), "chat", "machine_removal_requested", "cancelled"],
    ["custom notification sent", (analytics: FeatureAnalytics) => captureNotificationSentAnalytics({ analytics, surface: "api", outcome: "completed" }), "attention", "notification_sent", "completed"],
    ["custom notification over the hourly cap", (analytics: FeatureAnalytics) => captureNotificationSentAnalytics({ analytics, surface: "api", outcome: "skipped_budget" }), "attention", "notification_sent", "skipped_budget"],
    ["custom notification failed", (analytics: FeatureAnalytics) => captureNotificationSentAnalytics({ analytics, surface: "api", outcome: "failed" }), "attention", "notification_sent", "failed"],
    ["MCP server signed in", (analytics: FeatureAnalytics) => captureMcpServerSignInAnalytics({ analytics, surface: "desktop", outcome: "completed" }), "mcp_servers", "sign_in", "completed"],
    ["MCP server sign-in cancelled", (analytics: FeatureAnalytics) => captureMcpServerSignInAnalytics({ analytics, surface: "desktop", outcome: "cancelled" }), "mcp_servers", "sign_in", "cancelled"],
    ["Passwords turned on", (analytics: FeatureAnalytics) => capturePasswordsAnalytics({ analytics, surface: "api", action: "passwords_switched", outcome: "enabled" }), "passwords", "passwords_switched", "enabled"],
    ["agent signed up", (analytics: FeatureAnalytics) => capturePasswordsAnalytics({ analytics, surface: "api", action: "agent_signed_up", outcome: "completed" }), "passwords", "agent_signed_up", "completed"],
    ["secrets exec failed", (analytics: FeatureAnalytics) => capturePasswordsAnalytics({ analytics, surface: "api", action: "secrets_exec", outcome: "failed" }), "passwords", "secrets_exec", "failed"],
    ["fallback chain saved", (analytics: FeatureAnalytics) => captureFallbackChainAnalytics({ analytics, surface: "api", action: "fallback_chain_set", outcome: "enabled", provider: "anthropic" }), "chat", "fallback_chain_set", "enabled", "claude"],
    ["fallback chain cleared", (analytics: FeatureAnalytics) => captureFallbackChainAnalytics({ analytics, surface: "api", action: "fallback_chain_set", outcome: "disabled", provider: "codex" }), "chat", "fallback_chain_set", "disabled", "codex"],
  ] as const)("%s survives the allowlist with only closed values", (_label, capture, feature, action, outcome, provider?: string) => {
    const { analytics, captured } = recorder();
    capture(analytics);
    expect(captured).toHaveLength(1);
    const properties = (captured[0] as { properties: Record<string, unknown> }).properties;
    expect(properties).toEqual({ feature, action, outcome, ...(provider ? { provider } : {}) });
    expect(sanitizeProductAnalyticsProperties("ade_feature_used", properties as never)).toEqual(properties);
  });
});
