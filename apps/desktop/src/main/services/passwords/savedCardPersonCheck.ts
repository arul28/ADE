import { AdeExpectedError } from "../../../shared/expectedError";
import { PASSWORDS_PERSON_CHECK_DECLINED } from "../../../shared/types/passwords";
import { checkPerson } from "./personCheck";

/**
 * A window's call that puts a saved value in a temporary file the agent can
 * read (`project_secret.answerWithSaved` with `delivery: "file"`) is a reveal
 * to the agent, so the person proves it is them first, on this computer,
 * like Settings' Show. Checked here in main, before the call leaves for the
 * chat's machine; the brain refuses a pick that leaves the place unsaid.
 */
export async function checkPersonBeforeRuntimeAction(domain: string, action: string, args: unknown): Promise<void> {
  if (domain !== "project_secret" || action !== "answerWithSaved") return;
  const input = args && typeof args === "object" ? args as Record<string, unknown> : {};
  if (input.delivery !== "file") return;
  if (!(await checkPerson("put a saved value in a temporary file the agent can read", "Allow"))) {
    throw new AdeExpectedError(PASSWORDS_PERSON_CHECK_DECLINED, "user");
  }
}
