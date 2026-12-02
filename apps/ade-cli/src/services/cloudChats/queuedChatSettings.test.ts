import { describe, expect, it } from "vitest";
import { applyPickedChatSettings, cloudChatSessionUpdate } from "./queuedChatSettings";

/**
 * The computer applies a kept message's picked settings before it sends it. A
 * setting the chat refuses never loses the message, unless the message's
 * controls change the chat's access level: then the message is not sent, so
 * it never runs at a level the person changed.
 */
describe("a queued message's picked settings on its computer", () => {
  const LOWERED = { controls: { claudePermissionMode: "default" }, controlsRequired: true };
  const SAME = { controls: { claudePermissionMode: "bypassPermissions" } };
  const refuses = async () => { throw new Error("no such mode"); };

  it.each([
    { label: "a lowered level the chat applies", settings: LOWERED, apply: async () => {}, sent: true },
    { label: "a lowered level the chat refuses", settings: LOWERED, apply: refuses, sent: false },
    { label: "a lowered level on a computer that can't apply settings", settings: LOWERED, apply: undefined, sent: false },
    { label: "the same level the chat refuses", settings: SAME, apply: refuses, sent: true },
    { label: "no settings at all", settings: undefined, apply: refuses, sent: true },
  ])("$label: sent $sent", async ({ settings, apply, sent }) => {
    const outcome = applyPickedChatSettings({
      apply,
      projectId: "p1",
      sessionId: "c1",
      settings,
      modelId: null,
      logger: { warn: () => {} },
      logEvent: "test",
    });
    if (sent) await expect(outcome).resolves.toEqual({});
    else await expect(outcome).rejects.toThrow(/access level/);
  });
});

/**
 * What the computer changes on the chat for a kept message's settings: only
 * what differs from the chat now (every queued send carries all the picks the
 * person still sees), except that a model switch takes every control with it,
 * so the switch keeps the picked access instead of capping it.
 */
describe("the chat update for a queued message's settings", () => {
  const CODEX_FULL = { modelId: "openai/gpt-6.2-sol", permissionMode: "full-auto", codexSandbox: "danger-full-access", reasoningEffort: "high" };
  const CLAUDE = "anthropic/claude-opus-5-5";

  it.each([
    {
      label: "a model switch takes its controls, even ones the chat already has",
      settings: { modelId: CLAUDE, controls: { permissionMode: "full-auto", claudePermissionMode: "default" } },
      now: CODEX_FULL,
      update: { sessionId: "c1", modelId: CLAUDE, permissionMode: "full-auto", claudePermissionMode: "default" },
    },
    {
      label: "the same model: only the control that differs",
      settings: { modelId: CODEX_FULL.modelId, reasoningEffort: "high", controls: { permissionMode: "default", codexSandbox: "danger-full-access" } },
      now: CODEX_FULL,
      update: { sessionId: "c1", permissionMode: "default" },
    },
    {
      label: "Fast off for a chat whose summary leaves Fast out: nothing",
      settings: { modelId: CODEX_FULL.modelId, fastMode: false, controls: { permissionMode: "full-auto" } },
      now: CODEX_FULL,
      update: null,
    },
    {
      label: "a chat it couldn't read: everything",
      settings: { modelId: CLAUDE, reasoningEffort: null, fastMode: false, controls: { claudePermissionMode: "default" } },
      now: null,
      update: { sessionId: "c1", modelId: CLAUDE, reasoningEffort: null, fastMode: false, claudePermissionMode: "default" },
    },
  ])("$label", ({ settings, now, update }) => {
    expect(cloudChatSessionUpdate("c1", settings, now)).toEqual(update);
  });
});
