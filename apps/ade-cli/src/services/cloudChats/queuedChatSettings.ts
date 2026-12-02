/**
 * The chat settings a person picked with a message the account kept for this
 * computer (a queued message, or a continue launch's first message): applied
 * to the chat before the message goes.
 *
 * A setting the chat refuses never loses the message: it goes on the chat's
 * current settings. The one exception is required controls
 * (`CloudChatMessageSettings.controlsRequired`): they change the chat's
 * access level, so a message whose controls were not applied is not sent.
 * It fails with a sentence that says so, and the person sends it again.
 */

import {
  cloudChatMessageSettingsOf,
  type CloudChatMessageSettings,
} from "../../../../account-directory/src/cloud/contract";
import type { AgentChatUpdateSessionArgs } from "../../../../desktop/src/shared/types/chat";

type Logger = { warn: (event: string, meta?: Record<string, unknown>) => void };

/** What a chat's settings are applied with (the brain's `applyCloudChatSettings`). */
export type ApplyChatSettings = (
  projectId: string,
  sessionId: string,
  settings: CloudChatMessageSettings & { modelId?: string | null },
) => Promise<void>;

/** The chat as it is now (its summary), for what the settings change; null when it couldn't be read. */
type ChatNow = { modelId?: string | null; model?: string | null; reasoningEffort?: string | null } & Partial<Record<string, unknown>> | null;

/**
 * The chat's `updateSession` for a message's picked settings: only what
 * differs from the chat now (the queue sends the chat's own model with every
 * message), with the agent's controls (its access level among them) in the
 * same update, as the person's own app sends them with a model switch. Null
 * when nothing changes.
 */
export function cloudChatSessionUpdate(
  sessionId: string,
  settings: CloudChatMessageSettings & { modelId?: string | null },
  now: ChatNow,
): AgentChatUpdateSessionArgs | null {
  const update: AgentChatUpdateSessionArgs = { sessionId };
  // `unset` is what a field the summary leaves out means (Fast off when it says nothing).
  const differs = (key: string, value: unknown, unset: unknown = null) =>
    !now || JSON.stringify(now[key] ?? unset) !== JSON.stringify(value ?? unset);
  if (settings.presetId !== undefined && differs("presetId", settings.presetId)) update.presetId = settings.presetId;
  const modelId = settings.modelId?.trim();
  if (modelId && modelId !== (now?.modelId ?? now?.model)) update.modelId = modelId;
  if (settings.reasoningEffort !== undefined && differs("reasoningEffort", settings.reasoningEffort)) {
    update.reasoningEffort = settings.reasoningEffort;
  }
  if (settings.fastMode !== undefined && (differs("fastMode", settings.fastMode, false) || (settings.fastTier !== undefined && differs("fastTier", settings.fastTier)))) {
    update.fastMode = settings.fastMode;
    if (settings.fastTier !== undefined) update.fastTier = settings.fastTier;
  }
  // Checked by the contract (`cloudChatMessageSettingsOf`): known fields, short words, null only where the field takes
  // it. Each queued send carries every pick the person still sees, so only what differs from the chat goes, except
  // with a model switch: all of them go with it, so the switch keeps the picked access instead of capping it.
  const switches = update.modelId !== undefined || update.presetId !== undefined;
  for (const [key, value] of Object.entries(settings.controls ?? {})) {
    if (value === undefined) continue;
    if (!switches && now && key in now && !differs(key, value)) continue;
    Object.assign(update, { [key]: value });
  }
  return Object.keys(update).length > 1 ? update : null;
}

/** Why a message with required controls was not sent: the person reads it on the message. */
export function controlsNotAppliedSentence(reason: string): string {
  return `The access level you picked couldn't be set on this chat (${reason}), so the message wasn't sent. Send it again.`;
}

/**
 * Applies a message's picked settings (with its model) to the chat. Returns
 * "Compact first", which goes with the send only. Throws, so the message is
 * not sent, only when required controls were not applied.
 */
export async function applyPickedChatSettings(args: {
  apply: ApplyChatSettings | undefined;
  projectId: string;
  sessionId: string;
  settings: unknown;
  modelId: string | null | undefined;
  logger: Logger;
  logEvent: string;
  logMeta?: Record<string, unknown>;
  /** False: a model with no other setting is not applied (a continue's chat already runs its launch's model). */
  modelAloneApplies?: boolean;
}): Promise<{ compactFirst?: boolean }> {
  // Older servers send no settings; the same checks as the server's.
  const { compactFirst, ...chatSettings } = cloudChatMessageSettingsOf(args.settings) ?? {};
  const required = chatSettings.controlsRequired === true;
  if (Object.keys(chatSettings).length > 0 || (args.modelId && args.modelAloneApplies !== false)) {
    if (!args.apply) {
      if (required) throw new Error(controlsNotAppliedSentence("this computer can't change a chat's settings"));
    } else {
      try {
        await args.apply(args.projectId, args.sessionId, { ...chatSettings, modelId: args.modelId ?? null });
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        args.logger.warn(args.logEvent, { ...args.logMeta, required, error: reason });
        if (required) throw new Error(controlsNotAppliedSentence(reason.slice(0, 160)));
      }
    }
  }
  return compactFirst !== undefined ? { compactFirst } : {};
}
