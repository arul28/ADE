import { BRAND } from "../../../shared/brand";
import { ADE_FREE_MODELS_REFUSAL_CODE } from "../../../shared/adeFreeModels";
import type { ChatErrorPresentation } from "../../../shared/chatErrorPresentation";

/**
 * The two ADE Free Models refusals a chat can't fix by retrying alone
 * (`CloudFreeModelsErrorCode`): the account server's OpenAI-shaped error
 * reaches the transcript through OpenCode as its message (and, where OpenCode
 * keeps it, its code), so both are read. Any machine, any chat: the words are
 * the server's.
 * - `locked`: the GitHub rule holds them; a card (no charge) unlocks them.
 * - `no_cards`: a long stretch of work with no ad asked for; a message sent
 *   with the chat on screen asks for one and lets them run again.
 * - `other`: any other `free_models_*` refusal (turned off, a country, the
 *   busy limit…): the server's own sentence is the line.
 */
export type AdeFreeModelsRefusal = "locked" | "no_cards" | "other";

const LOCKED = [/free_models_locked/, /to unlock (?:ADE|DAEX) Free Models/i];
const NO_CARDS = [/free_models_no_cards/, /(?:ADE|DAEX) Free Models are paid for by the (?:sponsored cards|ads)/i];

export function adeFreeModelsRefusalOf(...texts: Array<string | null | undefined>): AdeFreeModelsRefusal | null {
  const text = texts.filter((part): part is string => typeof part === "string" && part.length > 0).join("\n");
  if (!text || !/free.?models/i.test(text)) return null;
  if (LOCKED.some((pattern) => pattern.test(text))) return "locked";
  if (NO_CARDS.some((pattern) => pattern.test(text))) return "no_cards";
  if (ADE_FREE_MODELS_REFUSAL_CODE.test(text)) return "other";
  return null;
}

/** The transcript's line for each refusal; the server's own words stay under Details. */
export function adeFreeModelsRefusalPresentation(refusal: AdeFreeModelsRefusal, technicalDetail: string, serverMessage = ""): ChatErrorPresentation {
  // The line is the server's own sentence (it names the way out); the transcript shows only the title.
  if (refusal === "other") {
    return {
      title: serverMessage.trim() || `${BRAND.NAME} Free Models didn't answer. Try again in a moment.`,
      body: "",
      technicalDetail,
    };
  }
  return refusal === "locked"
    ? {
        title: `${BRAND.NAME} Free Models are locked`,
        body: "Add a card (no charge) to unlock them. This chat is kept; retry once they're unlocked.",
        technicalDetail,
      }
    : {
        title: `${BRAND.NAME} Free Models are paused`,
        body: `No ad was asked for during a long stretch of work, and ads pay for ${BRAND.NAME} Free Models. Send a message with this chat on screen: the ad it asks for brings them back.`,
        technicalDetail,
      };
}
