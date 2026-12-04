import {
  PROJECT_SECRET_ACTION_QUESTION_ID,
  PROJECT_SECRET_DELIVERY_OPTIONS,
  PROJECT_SECRET_DELIVERY_QUESTION_ID,
  PROJECT_SECRET_REASON_MAX_CHARS,
  PROJECT_SECRET_REQUEST_METADATA_KEY,
  PROJECT_SECRET_VALUE_QUESTION_ID,
  projectSecretNameError,
  readProjectSecretDelivery,
  readProjectSecretRequestCard,
  type ProjectSecretDelivery,
  type ProjectSecretRequestCard,
  type ProjectSecretRequestResult,
} from "../../../shared/projectSecretRequest";
import type { ProjectSecretSetArgs, ProjectSecretSummary, ProjectSecretsListResult } from "../../../shared/types/projectSecrets";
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

export type ProjectSecretRequestDeps = {
  requestChatInput: CardRequestChatInput;
  projectSecrets: {
    listFresh(): Promise<ProjectSecretsListResult>;
    set(args: ProjectSecretSetArgs): Promise<ProjectSecretSummary>;
  };
  /**
   * Temporary private files (`secretTempFiles.ts`) on the machine that runs the
   * chat. Absent: the card offers only the project's secrets.
   */
  secretFiles?: {
    write(input: { chatSessionId: string; requestId: string | null; name: string; value: string; ttlMs: number | null }): {
      path: string;
      expiresAt: string;
    };
    find(input: { chatSessionId: string; requestId: string }): { path: string; expiresAt: string } | null;
  } | null;
};

/** A retry key is the agent's own label for one ask: short and printable. */
const REQUEST_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;

/**
 * Asks still waiting on the person, by chat and retry key, so an agent that
 * re-runs the command while the card is open joins the same card instead of
 * raising a second one.
 */
const inFlightByRequestId = new Map<string, Promise<ProjectSecretRequestResult>>();

/**
 * A saved secret the person picked on the card (`answerWithSaved`), by chat
 * and name, for the card's own save: the answer carries the value, and this
 * says where it was kept, so a "this computer only" secret stays here.
 */
const pickedSecrets = createCardPicks<{ value: string; deviceOnly: boolean }>();
const secretCardKey = (chatSessionId: string, name: string): string => `${chatSessionId}\u0000${name}`;

/**
 * `project_secret.request` — ask the person in this chat for a secret and
 * store it in the project's secrets.
 *
 * Blocks until the person answers, declines, or the wait runs out. The value
 * is the answer to an `isSecret` question: it reaches this function in memory,
 * goes straight to `projectSecrets.set`, and is dropped. It never lands on a
 * transcript event (the resolved event drops secret answers), never in a log
 * line here, and never in the result — the caller learns only the outcome.
 */
export async function requestProjectSecretFromUser(
  deps: ProjectSecretRequestDeps,
  rawArgs: unknown,
): Promise<ProjectSecretRequestResult> {
  const args = readCardArgs(rawArgs);
  const chatSessionId = typeof args.chatSessionId === "string" ? args.chatSessionId.trim() : "";
  if (!chatSessionId) {
    throw new Error("Asking for a secret needs a chat to ask in. Run `daex secrets request` from inside a DAEX chat.");
  }
  const rawRequestId = typeof args.requestId === "string" ? args.requestId.trim() : "";
  if (rawRequestId && !REQUEST_ID_PATTERN.test(rawRequestId)) {
    throw new Error("--request-id may use letters, numbers, '.', '_', ':' and '-' (max 128 characters).");
  }
  const requestId = rawRequestId || null;
  if (requestId) {
    // A retry of an ask already answered with a file gets that same file:
    // the person is not asked twice, and the card that answered cannot be
    // re-used to send the value anywhere else.
    const earlier = deps.secretFiles?.find({ chatSessionId, requestId }) ?? null;
    const name = typeof args.name === "string" ? args.name.trim() : "";
    if (earlier) {
      return { name, saved: true, delivery: "file", file: earlier.path, expiresAt: earlier.expiresAt, reused: true };
    }
    return await joinInFlight(inFlightByRequestId, `${chatSessionId}\u0000${requestId}`, () => askProjectSecret(deps, args, chatSessionId, requestId));
  }
  return await askProjectSecret(deps, args, chatSessionId, null);
}

async function askProjectSecret(
  deps: ProjectSecretRequestDeps,
  args: Record<string, unknown>,
  chatSessionId: string,
  requestId: string | null,
): Promise<ProjectSecretRequestResult> {
  const rawName = typeof args.name === "string" ? args.name.trim() : "";
  const nameError = projectSecretNameError(rawName);
  if (nameError) throw new Error(nameError);
  const name = rawName;
  const reason = (typeof args.reason === "string" ? args.reason.trim() : "").slice(0, PROJECT_SECRET_REASON_MAX_CHARS);
  if (!reason) {
    throw new Error("Say why you need the secret (--reason). The person decides from that one line.");
  }
  const generate = args.generate === true;
  const timeoutMs = cardTimeoutMs(args);

  const askedDelivery = args.delivery == null ? "secrets" : readProjectSecretDelivery(args.delivery);
  if (!askedDelivery) throw new Error("--delivery must be `secrets` or `file`.");
  const secretFiles = deps.secretFiles ?? null;
  if (askedDelivery === "file" && !secretFiles) {
    throw new Error("This DAEX runtime cannot write temporary secret files. Ask without --delivery file.");
  }
  const delivery: ProjectSecretDelivery = askedDelivery;
  const ttlMs = typeof args.ttlMs === "number" && Number.isFinite(args.ttlMs) ? Math.floor(args.ttlMs) : null;

  const exists = (await deps.projectSecrets.listFresh()).secrets.some((secret) => secret.name === name);
  const card: ProjectSecretRequestCard = { name, reason, generate, exists, delivery };

  // A client that draws the native card reads the metadata; any other client
  // (an older desktop, the phone) still gets a working password
  // question, with a keep/replace pick first when the name already exists.
  //
  // The delivery pick is always there (when this runtime can write files), so
  // every client lets the person choose, with the agent's ask as the default.
  const questions = [
    ...(secretFiles
      ? [{
          id: PROJECT_SECRET_DELIVERY_QUESTION_ID,
          header: name,
          question: `Where should ${BRAND.NAME} keep ${name}?`,
          allowsFreeform: false,
          options: PROJECT_SECRET_DELIVERY_OPTIONS.map((option) => ({
            label: option.label,
            value: option.value,
            description: option.description,
            recommended: option.value === delivery,
          })),
        }]
      : []),
    ...(exists
      ? [{
          id: PROJECT_SECRET_ACTION_QUESTION_ID,
          header: name,
          question: `${name} already has a value in this project.`,
          allowsFreeform: false,
          options: [
            { label: "Keep existing", value: "keep", recommended: true },
            { label: "Replace", value: "replace" },
          ],
        }]
      : []),
    {
      id: PROJECT_SECRET_VALUE_QUESTION_ID,
      header: name,
      question: reason,
      allowsFreeform: true,
      isSecret: true,
    },
  ];

  // The save happens while the user's answer is being accepted, before the
  // card resolves: if it fails, the card stays open with the error instead of
  // showing a "saved" receipt for a secret that was not stored.
  let saved = false;
  let replaced = false;
  let fileResult: { path: string; expiresAt: string } | null = null;
  const beforeAccept = async (answers: Record<string, string[]>): Promise<void> => {
    const action = answers[PROJECT_SECRET_ACTION_QUESTION_ID]?.[0] ?? null;
    const value = answers[PROJECT_SECRET_VALUE_QUESTION_ID]?.[0] ?? "";
    // A client that sends no pick (an older desktop's native card) gets what
    // the agent asked for: a file request never lands in the project's secrets.
    const chosen = readProjectSecretDelivery(answers[PROJECT_SECRET_DELIVERY_QUESTION_ID]?.[0]) ?? delivery;
    if (chosen === "file" && secretFiles) {
      // An existing project secret is not touched; keep/replace does not apply.
      if (!value) return;
      try {
        fileResult = secretFiles.write({ chatSessionId, requestId, name, value, ttlMs });
      } catch (error) {
        const detail = error instanceof Error ? error.message : "unknown error";
        throw new Error(`DAEX could not write the private file for ${name}: ${detail}`);
      }
      saved = true;
      return;
    }
    // An existing value is replaced only on an explicit "replace"; an answer
    // that skips the pick keeps it.
    if (!value || (exists && action !== "replace")) return;
    // Only the pick this exact value came from: a typed answer never matches.
    const picked = pickedSecrets.take(secretCardKey(chatSessionId, name), (pick) => pick.value === value);
    try {
      await deps.projectSecrets.set({ name, value, ...(picked?.deviceOnly ? { storage: "device" as const } : {}) });
    } catch (error) {
      // The service's own messages never carry the value.
      const detail = error instanceof Error ? error.message : "unknown error";
      throw new Error(`DAEX could not save ${name}: ${detail}`);
    }
    saved = true;
    replaced = exists;
  };

  const response = await deps.requestChatInput({
    beforeAccept,
    chatSessionId,
    title: `Secret needed: ${name}`,
    body: reason,
    timeoutMs,
    allowsFreeform: true,
    eventDescription: `Secret needed: ${name}`,
    providerMetadata: { [PROJECT_SECRET_REQUEST_METADATA_KEY]: card },
    questions,
  });

  if (response.timedOut) {
    throw new Error(`Nobody answered the request for ${name} in time. Ask again when the person is around.`);
  }
  if (cardWasDeclined(response)) {
    return { name, saved: false, declined: true };
  }
  const file = fileResult as { path: string; expiresAt: string } | null;
  if (saved && file) {
    return { name, saved: true, delivery: "file", file: file.path, expiresAt: file.expiresAt };
  }
  if (saved) return { name, saved: true, replaced };
  return exists ? { name, saved: false, kept: true } : { name, saved: false, declined: true };
}

export type ProjectSecretSavedAnswerDeps = CardSavedAnswerChats & {
  passwords: {
    listSummaries(): Promise<PasswordItemSummary[]>;
    revealValue(input: { itemId: string; field: "value" }): Promise<string | null>;
    recordUse(input: { itemId: string; kind: "login" | "secret"; target: string; by: "person" | "agent"; chatSessionId: string | null }): Promise<void>;
  };
  logger: CardLogger;
};

/**
 * `project_secret.answerWithSaved` — the person picked a secret already in
 * Passwords & Secrets on the private secret card. Runs on the machine that
 * runs the chat: the secret is read there (so another computer's "this
 * computer only" secret is never in reach) and answers the card exactly as a
 * typed value would, through the card's own save. Nothing comes back but the
 * name.
 *
 * Secrets only: a project secret is the agent's to use (`daex secrets exec`),
 * so a website login's password never goes in one this way. A secret kept on
 * this computer only stays on this computer.
 */
export async function answerProjectSecretRequestWithSaved(
  deps: ProjectSecretSavedAnswerDeps,
  rawArgs: unknown,
): Promise<{ name: string }> {
  const { args, sessionId, itemId, savedItemId } = readSavedAnswerArgs(rawArgs);
  const request = findOpenCard(deps, sessionId, itemId);
  const card = readProjectSecretRequestCard(request);
  if (!card) throw new AdeExpectedError("That card is not a secret card.", "user");
  const saved = (await deps.passwords.listSummaries()).find((item) => item.id === savedItemId);
  if (saved?.kind !== "secret") {
    throw new AdeExpectedError("That secret isn't in Passwords & Secrets on the computer running this chat.", "user");
  }
  const asks = (id: string) => request.questions.some((question) => question.id === id);
  // Said out loud, never the card's default: the person's desktop asks for
  // Touch ID before a saved value goes to a file, and reads only this field.
  const asked = readProjectSecretDelivery(args.delivery);
  if (asks(PROJECT_SECRET_DELIVERY_QUESTION_ID) && !asked) {
    throw new AdeExpectedError("Say where the saved value goes: `secrets` or `file`.", "user");
  }
  // A runtime that writes no files asks no "where": the value is saved.
  const delivery: ProjectSecretDelivery = asks(PROJECT_SECRET_DELIVERY_QUESTION_ID) && asked ? asked : "secrets";
  const value = await deps.passwords.revealValue({ itemId: savedItemId, field: "value" });
  if (!value) throw new AdeExpectedError(`${saved.title} has no value to use.`, "user");
  const answers: Record<string, string[]> = { [PROJECT_SECRET_VALUE_QUESTION_ID]: [value] };
  if (asks(PROJECT_SECRET_DELIVERY_QUESTION_ID)) answers[PROJECT_SECRET_DELIVERY_QUESTION_ID] = [delivery];
  // Picking a saved item over an existing value is the person's "replace".
  if (asks(PROJECT_SECRET_ACTION_QUESTION_ID)) answers[PROJECT_SECRET_ACTION_QUESTION_ID] = ["replace"];
  await pickedSecrets.deliver(secretCardKey(sessionId, card.name), { value, deviceOnly: saved.deviceOnly }, () =>
    // Said out loud: a chat card reads a missing decision as "decline".
    deps.respondToDaexCard({ sessionId, itemId, decision: "accept", answers }));
  notePickUse(deps.logger, "project_secret.saved_pick_activity_failed", deps.passwords.recordUse({
    itemId: savedItemId,
    kind: "secret",
    target: `${card.name} (${delivery === "file" ? "temporary file" : "secret card"})`,
    by: "person",
    chatSessionId: sessionId,
  }));
  return { name: card.name };
}
