import { describe, expect, it } from "vitest";
import { adeFreeModelsRefusalOfError } from "./adeFreeModels";
import { adeFreeModelsRefusalOf } from "../renderer/components/chat/adeFreeModelsRefusal";

/** The error OpenCode hands the brain for an account server refusal (seen on dev). */
function openCodeRefusal(status: number, code: string, message: string): unknown {
  return {
    type: "provider.auth",
    message,
    status,
    response: { body: JSON.stringify({ error: { message, type: "invalid_request_error", code } }) },
  };
}

describe("ADE Free Models refusals, from the account server to the chat", () => {
  it.each([
    [403, "free_models_no_cards", "DAEX Free Models are paid for by the ads in your chats. Open this chat in DAEX and let an ad show to keep going.", "no_cards"],
    [403, "free_models_locked", "Add a card (no charge) in DAEX to unlock DAEX Free Models.", "locked"],
    [403, "free_models_consent", "Turn on DAEX Free Models in DAEX first.", "other"],
    [403, "free_models_off", "DAEX Free Models aren't available right now.", "other"],
    [403, "free_models_country", "DAEX Free Models are available only in the US and Canada for now.", "other"],
    [403, "free_models_not_watched", "DAEX Free Models run only while you have this chat open in DAEX. Open the chat to continue.", "other"],
    [429, "free_models_limit", "You've used DAEX Free Models a lot in a short time. Try again in a minute.", "other"],
  ] as const)("a %i %s keeps the server's code and sentence", (status, code, message, kind) => {
    const refusal = adeFreeModelsRefusalOfError(openCodeRefusal(status, code, message));
    expect(refusal).toEqual({ code, message });
    // The chat event carries the sentence as its message and the code as its detail.
    expect(adeFreeModelsRefusalOf(undefined, refusal?.message, refusal?.code)).toBe(kind);
  });

  it.each([
    ["a provider's own sign-in failure", { type: "provider.auth", message: "Invalid API key", status: 401, response: { body: "{\"error\":{\"code\":\"invalid_api_key\"}}" } }],
    ["a network failure", new Error("fetch failed")],
    ["a code with no sentence", { message: "Forbidden", status: 403, response: { body: "{\"error\":{\"code\":\"free_models_off\"}}" } }],
  ])("%s is not read as a Free Models refusal", (_name, error) => {
    expect(adeFreeModelsRefusalOfError(error)).toBeNull();
  });
});
