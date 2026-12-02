import { describe, expect, it, vi } from "vitest";
import { applyPickedChatSettings } from "./queuedChatSettings";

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
    const applied = apply ? vi.fn(apply) : undefined;
    const outcome = applyPickedChatSettings({
      apply: applied,
      projectId: "p1",
      sessionId: "c1",
      settings,
      modelId: settings ? "anthropic/claude-opus-5-5" : null,
      logger: { warn: () => {} },
      logEvent: "test",
    });
    if (sent) await expect(outcome).resolves.toEqual({});
    else await expect(outcome).rejects.toThrow(/access level/);
    // The controls go to the chat with the model, in one update.
    if (settings && applied) {
      expect(applied).toHaveBeenCalledWith("p1", "c1", expect.objectContaining({ controls: settings.controls, modelId: "anthropic/claude-opus-5-5" }));
    }
  });
});
