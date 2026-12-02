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
  type CloudChatMessageControls,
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

/** Controls whose field takes null as a value of its own; any other null is left out. */
const NULLABLE_CONTROLS = new Set(["interactionMode", "copilotAutoTier", "cursorModeId"]);

/** The chat `updateSession` fields of a message's controls. */
export function cloudChatControlsUpdate(controls: CloudChatMessageControls | null | undefined): Partial<AgentChatUpdateSessionArgs> {
  if (!controls) return {};
  const update: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(controls)) {
    if (value === undefined) continue;
    if (value === null && !NULLABLE_CONTROLS.has(key)) continue;
    update[key] = value;
  }
  return update as Partial<AgentChatUpdateSessionArgs>;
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
}): Promise<{ compactFirst?: boolean }> {
  // Older servers send no settings; the same checks as the server's.
  const { compactFirst, ...chatSettings } = cloudChatMessageSettingsOf(args.settings) ?? {};
  const required = chatSettings.controlsRequired === true;
  if (Object.keys(chatSettings).length > 0 || args.modelId) {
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
