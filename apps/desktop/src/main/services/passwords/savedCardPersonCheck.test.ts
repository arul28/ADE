import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RemoteRuntimeActionRequest } from "../../../shared/types/remoteRuntime";

// The OS prompt (Touch ID, Windows Hello, a confirm dialog) is the process boundary.
const checkPerson = vi.fn();
vi.mock("./personCheck", () => ({ checkPerson: (...args: unknown[]) => checkPerson(...args) }));

const { checkPersonBeforeRuntimeAction } = await import("./savedCardPersonCheck");

type Request = Pick<RemoteRuntimeActionRequest, "args" | "arg" | "argsList">;
const toFile = { sessionId: "chat", itemId: "card", savedItemId: "s1", delivery: "file" };
const toSecrets = { ...toFile, delivery: "secrets" };
const otherSite = { sessionId: "chat", itemId: "card", savedItemId: "l1", otherSite: true, savedSite: "github.com", cardSite: "evil.example" };

describe("checkPersonBeforeRuntimeAction", () => {
  beforeEach(() => checkPerson.mockReset());

  // The brain reads argsList[0], else an `arg` that survived the trip, else
  // `args`; the check must ask whichever of them carries the risky choice.
  it.each<{ name: string; domain: string; action: string; request: Request; asks: RegExp | null; person?: "presence" | null }>([
    { name: "a saved secret into a temporary file", domain: "project_secret", action: "answerWithSaved", request: { args: toFile }, asks: /temporary file the agent can read/ },
    { name: "the file choice hidden under `arg: undefined`", domain: "project_secret", action: "answerWithSaved", request: { args: toFile, arg: undefined }, asks: /temporary file/ },
    { name: "the file choice in `arg` while `args` says secrets", domain: "project_secret", action: "answerWithSaved", request: { args: toSecrets, arg: toFile }, asks: /temporary file/ },
    { name: "the file choice in `argsList`", domain: "project_secret", action: "answerWithSaved", request: { argsList: [toFile] }, asks: /temporary file/ },
    { name: "a saved secret into the project's secrets", domain: "project_secret", action: "answerWithSaved", request: { args: toSecrets }, asks: null },
    { name: "another site's login, naming both sites", domain: "passwords", action: "answerLoginWithSaved", request: { args: otherSite }, asks: /github\.com login to sign in to evil\.example/ },
    { name: "the card site's own login", domain: "passwords", action: "answerLoginWithSaved", request: { args: { ...otherSite, otherSite: undefined } }, asks: null },
    { name: "an action with no check", domain: "project_secret", action: "set", request: { args: toFile }, asks: null },
    { name: "the person saying no", domain: "project_secret", action: "answerWithSaved", request: { args: toFile }, asks: /temporary file/, person: null },
  ])("$name", async ({ domain, action, request, asks, person = "presence" }) => {
    checkPerson.mockResolvedValue(person);
    const call = checkPersonBeforeRuntimeAction(domain, action, request);
    if (person === null) {
      await expect(call).rejects.toThrow("Cancelled.");
    } else {
      await expect(call).resolves.toBeUndefined();
    }
    expect(checkPerson).toHaveBeenCalledTimes(asks ? 1 : 0);
    if (asks) expect(String(checkPerson.mock.calls[0]?.[0])).toMatch(asks);
  });
});
