import {
  readPasswordLoginRequestCard,
  PASSWORD_LOGIN_CHOICE_QUESTION_ID,
  PASSWORD_LOGIN_PASSWORD_QUESTION_ID,
  PASSWORD_LOGIN_REASON_MAX_CHARS,
  PASSWORD_LOGIN_REQUEST_METADATA_KEY,
  PASSWORD_LOGIN_USERNAME_QUESTION_ID,
  PASSWORD_LOGIN_WHERE_IT_GOES,
  type PasswordLoginRequestCard,
  type PasswordLoginRequestResult,
} from "../../../shared/passwordLoginRequest";
import { cardTimeoutMs, cardWasDeclined, findOpenCard, joinInFlight, readCardArgs, type CardRequestChatInput, type CardSavedAnswerChats } from "../chat/chatCardRequest";
import { BRAND } from "../../../shared/brand";
import { AdeExpectedError } from "../../../shared/expectedError";
import type { PasswordItemSummary } from "../../../shared/types/passwords";

export type PasswordLoginRequestDeps = {
  requestChatInput: CardRequestChatInput;
  passwords: {
    /** The page's site and exact origin, or null when Passwords won't fill it (not https). */
    siteForPage(pageUrl: string): { site: string; origin: string } | null;
    saveLogin(input: { origins: string[]; username: string; password: string }): Promise<{ id: string }>;
    addLoginOrigin(input: { itemId: string; origin: string }): Promise<{ id: string }>;
  };
};

export type PasswordLoginSavedAnswerDeps = CardSavedAnswerChats & {
  passwords: {
    listSummaries(): Promise<PasswordItemSummary[]>;
    recordUse(input: { itemId: string; kind: "login" | "secret"; target: string; by: "person" | "agent"; chatSessionId: string | null }): Promise<void>;
  };
};

/**
 * `passwords.answerLoginWithSaved` — the person picked a saved login on the
 * secure sign-in card. The login gains the card's exact address and answers
 * the card as "Save & sign in". Runs on the machine that runs the chat, so
 * the list it picks from is that machine's; no value leaves it or comes back.
 */
export async function answerPasswordLoginRequestWithSaved(
  deps: PasswordLoginSavedAnswerDeps,
  rawArgs: unknown,
): Promise<{ site: string; itemId: string }> {
  const args = readCardArgs(rawArgs);
  const sessionId = typeof args.sessionId === "string" ? args.sessionId.trim() : "";
  const itemId = typeof args.itemId === "string" ? args.itemId.trim() : "";
  const savedItemId = typeof args.savedItemId === "string" ? args.savedItemId.trim() : "";
  if (!sessionId || !itemId || !savedItemId) throw new AdeExpectedError("Name the chat, the card and the saved login.", "user");
  const card = readPasswordLoginRequestCard(findOpenCard(deps, sessionId, itemId));
  if (!card) throw new AdeExpectedError("That card is not a sign-in card.", "user");
  const saved = (await deps.passwords.listSummaries()).find((item) => item.id === savedItemId);
  if (saved?.kind !== "login") {
    throw new AdeExpectedError("That login isn't in Passwords on the computer running this chat.", "user");
  }
  const key = cardKey(sessionId, card.origin);
  pickedLogins.set(key, savedItemId);
  try {
    await deps.respondToInput({ sessionId, itemId, answers: { [PASSWORD_LOGIN_CHOICE_QUESTION_ID]: ["save"] } });
  } finally {
    if (pickedLogins.get(key) === savedItemId) pickedLogins.delete(key);
  }
  void deps.passwords.recordUse({ itemId: savedItemId, kind: "login", target: card.site, by: "person", chatSessionId: sessionId }).catch(() => {});
  return { site: card.site, itemId: savedItemId };
}

/** One card per chat and site: an agent that runs `signin` again joins it. */
const inFlight = new Map<string, Promise<PasswordLoginRequestResult>>();

/**
 * A saved login the person picked on the card, by chat and origin, set only
 * while `answerPasswordLoginRequestWithSaved` delivers its answer. The card's
 * own `beforeAccept` reads it, so the pick is saved and checked exactly where
 * a typed login is, and a failure keeps the card open with the error.
 */
const pickedLogins = new Map<string, string>();

const cardKey = (chatSessionId: string, origin: string): string => `${chatSessionId}\u0000${origin}`;

/**
 * `passwords.requestLogin` — ask the person in this chat for a login to the
 * page's site, and save it to Passwords.
 *
 * Blocks until the person answers, declines, or the wait runs out. The
 * username and password are `isSecret` answers: they reach this function in
 * memory, go straight to `saveLogin`, and are dropped. The result says only
 * what happened.
 */
export async function requestPasswordLoginFromUser(
  deps: PasswordLoginRequestDeps,
  rawArgs: unknown,
): Promise<PasswordLoginRequestResult> {
  const args = readCardArgs(rawArgs);
  const chatSessionId = typeof args.chatSessionId === "string" ? args.chatSessionId.trim() : "";
  if (!chatSessionId) {
    throw new Error("Asking for a login needs a chat to ask in. Run `daex browser signin` from inside a DAEX chat.");
  }
  const pageUrl = typeof args.pageUrl === "string" ? args.pageUrl.trim() : "";
  const target = deps.passwords.siteForPage(pageUrl);
  if (!target) throw new Error("Passwords fills logins only on https pages (or localhost).");
  return await joinInFlight(inFlight, cardKey(chatSessionId, target.origin), () => askLogin(deps, args, chatSessionId, target));
}

async function askLogin(
  deps: PasswordLoginRequestDeps,
  args: Record<string, unknown>,
  chatSessionId: string,
  target: { site: string; origin: string },
): Promise<PasswordLoginRequestResult> {
  const { site, origin } = target;
  const reason = (typeof args.reason === "string" ? args.reason.trim() : "").slice(0, PASSWORD_LOGIN_REASON_MAX_CHARS)
    || `Sign in to ${site} to continue.`;
  const card: PasswordLoginRequestCard = { site, origin, reason };

  let savedId: string | null = null;
  let choseSelf = false;
  // The save runs while the answer is accepted, before the card resolves: a
  // failed save keeps the card open with the error rather than a false receipt.
  const beforeAccept = async (answers: Record<string, string[]>): Promise<void> => {
    if (answers[PASSWORD_LOGIN_CHOICE_QUESTION_ID]?.[0] === "self") {
      choseSelf = true;
      return;
    }
    const picked = pickedLogins.get(cardKey(chatSessionId, origin));
    if (picked) {
      // A saved login the person chose for this page: it gains this exact
      // address, so the agent's sign-in (exact origin only) can fill it.
      try {
        savedId = (await deps.passwords.addLoginOrigin({ itemId: picked, origin })).id;
      } catch (error) {
        const detail = error instanceof Error ? error.message : "unknown error";
        throw new Error(`DAEX could not use that login for ${site}: ${detail}`);
      }
      return;
    }
    const username = (answers[PASSWORD_LOGIN_USERNAME_QUESTION_ID]?.[0] ?? "").trim();
    const password = answers[PASSWORD_LOGIN_PASSWORD_QUESTION_ID]?.[0] ?? "";
    if (!password) throw new Error("Enter the password, or choose to type it into the page yourself.");
    try {
      savedId = (await deps.passwords.saveLogin({ origins: [origin], username, password })).id;
    } catch (error) {
      // The service's own messages never carry a value.
      const detail = error instanceof Error ? error.message : "unknown error";
      throw new Error(`DAEX could not save the login for ${site}: ${detail}`);
    }
  };

  const response = await deps.requestChatInput({
    beforeAccept,
    chatSessionId,
    title: `Sign in to ${site}`,
    body: `${reason}\n\n${PASSWORD_LOGIN_WHERE_IT_GOES(site)}`,
    timeoutMs: cardTimeoutMs(args),
    allowsFreeform: true,
    eventDescription: `Sign-in needed: ${site}`,
    providerMetadata: { [PASSWORD_LOGIN_REQUEST_METADATA_KEY]: card },
    questions: [
      {
        id: PASSWORD_LOGIN_CHOICE_QUESTION_ID,
        header: site,
        question: `How do you want to sign in to ${site}?`,
        allowsFreeform: false,
        options: [
          { label: "Save & sign in", value: "save", description: PASSWORD_LOGIN_WHERE_IT_GOES(site), recommended: true },
          { label: "Enter it myself in the browser", value: "self", description: `Type it into the page yourself; ${BRAND.NAME} offers to save it after.` },
        ],
      },
      { id: PASSWORD_LOGIN_USERNAME_QUESTION_ID, header: site, question: "Username or email", allowsFreeform: true, isSecret: true },
      { id: PASSWORD_LOGIN_PASSWORD_QUESTION_ID, header: site, question: "Password", allowsFreeform: true, isSecret: true },
    ],
  });

  if (response.timedOut) {
    throw new Error(`Nobody answered the sign-in request for ${site} in time. Ask again when the person is around.`);
  }
  if (cardWasDeclined(response)) return { site, saved: false, declined: true };
  const itemId = savedId as string | null;
  if (itemId) return { site, saved: true, itemId };
  if (choseSelf) return { site, saved: false, signInYourself: true };
  return { site, saved: false, declined: true };
}
