import { AdeExpectedError } from "../../../shared/expectedError";
import type { RemoteRuntimeActionRequest } from "../../../shared/types/remoteRuntime";
import { PASSWORDS_PERSON_CHECK_DECLINED } from "../../../shared/types/passwords";
import { checkPerson } from "./personCheck";

type PersonCheckPrompt = { reason: string; label: string };

const shortText = (value: unknown, fallback: string): string =>
  typeof value === "string" && value.trim() ? value.trim().slice(0, 80) : fallback;

/**
 * A window's runtime action that hands a saved value further than the card
 * would on its own, so the person proves it is them first, on this computer,
 * like Settings' Show. Checked in main before the call leaves for the chat's
 * machine; the brain refuses each of these unless the call says so out loud.
 */
const PERSON_CHECKED_ACTIONS: Record<string, (input: Record<string, unknown>) => PersonCheckPrompt | null> = {
  // A temporary file is the agent's to read.
  "project_secret.answerWithSaved": (input) =>
    input.delivery === "file" ? { reason: "put a saved secret in a temporary file the agent can read", label: "Allow" } : null,
  // A login saved for another site, on the page the agent chose.
  "passwords.answerLoginWithSaved": (input) =>
    input.otherSite === true
      ? { reason: `use your saved ${shortText(input.savedSite, "login")} login to sign in to ${shortText(input.cardSite, "this site")}`, label: "Use login" }
      : null,
};

/**
 * Every argument shape the brain could hand the action (`argsList[0]`, `arg`,
 * `args`). Which one it uses depends on what survives the trip there, so the
 * check asks when any of them needs it: it fails closed.
 */
function candidateArgs(request: Pick<RemoteRuntimeActionRequest, "args" | "arg" | "argsList">): Record<string, unknown>[] {
  const asRecord = (value: unknown) => (value && typeof value === "object" && !Array.isArray(value) ? [value as Record<string, unknown>] : []);
  return [...asRecord(Array.isArray(request.argsList) ? request.argsList[0] : null), ...asRecord(request.arg), ...asRecord(request.args)];
}

export async function checkPersonBeforeRuntimeAction(
  domain: string,
  action: string,
  request: Pick<RemoteRuntimeActionRequest, "args" | "arg" | "argsList"> | null | undefined,
): Promise<void> {
  const rule = PERSON_CHECKED_ACTIONS[`${domain}.${action}`];
  if (!rule) return;
  const prompt = candidateArgs(request ?? {}).map(rule).find((found) => found !== null) ?? null;
  if (!prompt) return;
  if (!(await checkPerson(prompt.reason, prompt.label))) {
    throw new AdeExpectedError(PASSWORDS_PERSON_CHECK_DECLINED, "user");
  }
}
