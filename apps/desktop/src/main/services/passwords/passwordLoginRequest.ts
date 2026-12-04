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
import {
  cardTimeoutMs,
  cardWasDeclined,
  createCardPicks,
  findOpenCard,
  joinInFlight,
  readCardArgs,
  readSavedAnswerArgs,
  notePickUse,
  type CardLogger,
  type CardRequestChatInput,
  type CardSavedAnswerChats,
} from "../chat/chatCardRequest";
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
  logger: CardLogger;
};

/** One card per chat and site: an agent that runs `signin` again joins it. */
const inFlight = new Map<string, Promise<PasswordLoginRequestResult>>();

/**
 * A saved login the person picked on the card, by chat and origin, handed to
 * the card's own `beforeAccept` (`answerPasswordLoginRequestWithSaved`), so the
 * pick is saved where a typed login is and a failure keeps the card open.
 */
const pickedLogins = createCardPicks<{ itemId: string }>();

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
    const username = (answers[PASSWORD_LOGIN_USERNAME_QUESTION_ID]?.[0] ?? "").trim();
    const password = answers[PASSWORD_LOGIN_PASSWORD_QUESTION_ID]?.[0] ?? "";
    // A pick answers with no password of its own; a typed login always has one.
    const picked = password ? null : pickedLogins.take(cardKey(chatSessionId, origin), () => true);
    if (picked) {
      // A saved login the person chose for this page: it gains this exact
      // address, so the agent's sign-in (exact origin only) can fill it.
      try {
        savedId = (await deps.passwords.addLoginOrigin({ itemId: picked.itemId, origin })).id;
      } catch (error) {
        const detail = error instanceof Error ? error.message : "unknown error";
        throw new Error(`DAEX could not use that login for ${site}: ${detail}`);
      }
      return;
    }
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

/**
 * `passwords.answerLoginWithSaved` — the person picked a saved login on the
 * secure sign-in card. The login gains the card's exact address and answers
 * the card as "Save & sign in". Runs on the machine that runs the chat, so
 * the list it picks from is that machine's; no value leaves it or comes back.
 *
 * The card's address is the agent's page. A login saved for another site goes
 * there only with `otherSite: true`, which the person's desktop sends after
 * Touch ID / Windows Hello naming both sites (`savedCardPersonCheck.ts`).
 */
export async function answerPasswordLoginRequestWithSaved(
  deps: PasswordLoginSavedAnswerDeps,
  rawArgs: unknown,
): Promise<{ site: string; itemId: string }> {
  const { args, sessionId, itemId, savedItemId } = readSavedAnswerArgs(rawArgs);
  const card = readPasswordLoginRequestCard(findOpenCard(deps, sessionId, itemId));
  if (!card) throw new AdeExpectedError("That card is not a sign-in card.", "user");
  const saved = (await deps.passwords.listSummaries()).find((item) => item.id === savedItemId);
  if (saved?.kind !== "login" || !saved.hasPassword) {
    throw new AdeExpectedError("That login isn't in Passwords on the computer running this chat.", "user");
  }
  if (!saved.sites.includes(card.site) && args.otherSite !== true) {
    throw new AdeExpectedError(`That login is for ${saved.sites[0] ?? saved.title}, not ${card.site}. Confirm using it on ${card.site} first.`, "user");
  }
  await pickedLogins.deliver(cardKey(sessionId, card.origin), { itemId: savedItemId }, () =>
    // Said out loud: a chat card reads a missing decision as "decline".
    deps.respondToDaexCard({ sessionId, itemId, decision: "accept", answers: { [PASSWORD_LOGIN_CHOICE_QUESTION_ID]: ["save"] } }));
  notePickUse(deps.logger, "passwords.saved_pick_activity_failed",
    deps.passwords.recordUse({ itemId: savedItemId, kind: "login", target: card.site, by: "person", chatSessionId: sessionId }));
  return { site: card.site, itemId: savedItemId };
}
