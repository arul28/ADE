import { describe, expect, it, vi } from "vitest";
import type { OpenProjectBinding } from "../../../shared/types";
import {
  createQuickPromptContextRequests,
  quickPromptBindingAfterResult,
  quickPromptBindingForSend,
  quickPromptMaySendAgain,
  quickPromptSendUnconfirmed,
  type QuickPromptError,
  type QuickPromptResult,
  type QuickPromptSendBinding,
  type QuickPromptSubmit,
} from "../../../shared/quickPrompt";
import {
  ctoHomeAnswerForSend,
  ctoHomeAnswerFromState,
  sendQuickPromptToCto,
  type CtoHomeAnswer,
  type QuickPromptCtoDeps,
} from "./quickPromptCtoSend";

/** The tab is bound to this computer's checkout; the CTO lives on the Mac Studio. */
const TAB_PIN = { kind: "local", key: "local:/repo", rootPath: "/repo" } as unknown as OpenProjectBinding;
const HOME_PIN = {
  kind: "remote",
  key: "remote:studio:proj-1",
  targetId: "studio",
  projectId: "proj-1",
  rootPath: "/Users/me/repo",
} as unknown as OpenProjectBinding;
/** Where this computer last saw the CTO, before it moved to the Mac Studio on another device. */
const OLD_HOME_PIN = { kind: "remote", key: "remote:laptop:proj-1", targetId: "laptop", projectId: "proj-1", rootPath: "/repo" } as unknown as OpenProjectBinding;

const SUBMIT: QuickPromptSubmit = {
  target: { kind: "cto" },
  text: "Why is CI red?",
  files: [{ name: "shot.png", mimeType: "image/png", dataBase64: "iVBORw0KGgo=", size: 8 }],
  clientSendId: "send-1",
  projectKey: "/repo",
};

const TURN_ACTIVE = new Error("A turn is already active for this session.");
const NO_TURN_TO_STEER = new Error("No active turn to steer.");

type Call = { call: string; pin: string; args?: unknown };

/**
 * A CTO's computer. `send` and `steer` answer from a script, one entry per
 * call (an Error throws it; "landed-then-timeout" writes the message, then
 * throws as a pinned call that timed out would). Sends with a send id that
 * already landed are no-ops, as the brain's ledger makes them.
 */
function harness(options: {
  home?: CtoHomeAnswer;
  project?: QuickPromptCtoDeps["project"];
  sends?: Array<Error | "ok" | "landed-then-timeout">;
  /** "hang": the steer stays out until `releaseSteer()`. */
  steers?: Array<Error | "ok" | "queue_full" | "hang">;
  modelId?: string | null;
  saveError?: Error;
} = {}) {
  const calls: Call[] = [];
  const delivered: string[] = [];
  const landedIds = new Set<string>();
  const sends = [...(options.sends ?? ["ok"])];
  const steers = [...(options.steers ?? ["ok"])];
  const unconfirmedSteers = new Set<string>();
  let releaseSteer = (): void => {};
  const pinOf = (pin: OpenProjectBinding) => pin.key;
  const deps: QuickPromptCtoDeps = {
    project: options.project === undefined ? { name: "ADE", key: "/repo", binding: TAB_PIN } : options.project,
    projectOpening: false,
    resolveCtoHome: async () => {
      calls.push({ call: "resolveCtoHome", pin: "-" });
      return options.home ?? { status: "ready", pin: HOME_PIN, machineName: "Mac Studio" };
    },
    api: {
      ensureSession: async (pin) => {
        calls.push({ call: "ensureSession", pin: pinOf(pin) });
        return { id: "cto-session", modelId: options.modelId ?? "anthropic/claude-opus-5" };
      },
      saveTempAttachment: async (args, pin) => {
        calls.push({ call: "saveTempAttachment", pin: pinOf(pin), args });
        if (options.saveError) throw options.saveError;
        return { path: "/Users/me/.ade/tmp/shot.png" };
      },
      send: async (args, pin) => {
        calls.push({ call: "send", pin: pinOf(pin), args });
        const id = args.clientSendId ?? "";
        if (landedIds.has(id)) return;
        const next = sends.shift() ?? "ok";
        if (next instanceof Error) throw next;
        delivered.push(`send:${args.text}`);
        landedIds.add(id);
        if (next === "landed-then-timeout") throw new Error("Error invoking remote method: timed out");
      },
      steer: async (args, pin) => {
        calls.push({ call: "steer", pin: pinOf(pin), args });
        const next = steers.shift() ?? "ok";
        if (next instanceof Error) throw next;
        if (next === "queue_full") return { steerId: "", queued: false, reason: "queue_full" };
        if (next === "hang") await new Promise<void>((resolve) => { releaseSteer = resolve; });
        delivered.push(`steer:${args.text}`);
        return { steerId: "steer-1", queued: false };
      },
    },
    unconfirmedSteers,
    inFlight: new Set<string>(),
  };
  return { deps, calls, delivered, unconfirmedSteers, releaseSteer: () => releaseSteer() };
}

const kindOf = (result: Awaited<ReturnType<typeof sendQuickPromptToCto>>) => (result.ok ? "sent" : result.error.kind);

describe("sendQuickPromptToCto", () => {
  // The routing contract: every machine call goes to the CTO's home, never to
  // the machine the tab happens to be bound to.
  it.each<[string, Array<Error | "ok">, string]>([
    ["an idle CTO gets a send", ["ok"], "send"],
    ["a CTO mid-turn gets the message as a steer from the person", [TURN_ACTIVE], "steer"],
  ])("%s, on the CTO home's pin only", async (_name, sends, deliveredBy) => {
    const { deps, calls } = harness({ sends });
    const result = await sendQuickPromptToCto(SUBMIT, deps);

    expect(result).toEqual({
      ok: true,
      sent: { target: { kind: "cto" }, sessionId: "cto-session", projectName: "ADE", machineName: "Mac Studio" },
    });
    const machineCalls = calls.filter((entry) => entry.call !== "resolveCtoHome");
    expect(machineCalls.map((entry) => entry.pin)).not.toContain(TAB_PIN.key);
    expect(new Set(machineCalls.map((entry) => entry.pin))).toEqual(new Set([HOME_PIN.key]));
    const message = calls.find((entry) => entry.call === deliveredBy)!.args as Record<string, unknown>;
    expect(message).toMatchObject({
      sessionId: "cto-session",
      text: "Why is CI red?",
      attachments: [{ path: "/Users/me/.ade/tmp/shot.png", type: "image" }],
    });
    if (deliveredBy === "steer") expect(message.sentByUser).toBe(true);
    else expect(message.clientSendId).toBe("send-1");
  });

  // Not ready means nothing reaches any machine: no guess at where the CTO is.
  it.each<[string, CtoHomeAnswer, string]>([
    ["no home chosen yet", { status: "choose" }, "cto-not-set-up"],
    ["the home is offline", { status: "offline", machineName: "Mac Studio", reason: "Mac Studio is offline." }, "cto-offline"],
    ["the account could not confirm the home", { status: "unconfirmed" }, "cto-home-unconfirmed"],
    ["the person switched projects while the send waited", { status: "project-changed" }, "project-changed"],
  ])("refuses when %s, and calls no machine", async (_name, home, kind) => {
    const { deps, calls } = harness({ home });
    const result = await sendQuickPromptToCto(SUBMIT, deps);
    expect(kindOf(result)).toBe(kind);
    expect(calls.map((entry) => entry.call)).toEqual(["resolveCtoHome"]);
  });

  // The message is for the project the box showed: a window now showing
  // another project refuses it before anything reaches a machine.
  it("refuses a message for another project before any machine call", async () => {
    const { deps, calls } = harness();
    const result = await sendQuickPromptToCto({ ...SUBMIT, projectKey: "remote:studio:website" }, deps);
    expect(kindOf(result)).toBe("project-changed");
    expect(calls).toEqual([]);
  });

  // "Send again" after a send that may have landed in this project: the
  // person has since switched projects, and the retry never reaches the new
  // project's CTO (the brain's dedupe is per chat, so it would not catch it).
  it("refuses a retry once the window is on another project", async () => {
    const { deps, delivered } = harness({ sends: ["landed-then-timeout"] });
    expect(kindOf(await sendQuickPromptToCto(SUBMIT, deps))).toBe("send-unconfirmed");
    const switched = { ...deps, project: { name: "Website", key: "remote:studio:website", binding: HOME_PIN } };
    expect(kindOf(await sendQuickPromptToCto(SUBMIT, switched))).toBe("project-changed");
    expect(delivered).toEqual(["send:Why is CI red?"]);
  });

  it("refuses with no project open, before asking where the CTO is", async () => {
    const { deps, calls } = harness({ project: null });
    const result = await sendQuickPromptToCto(SUBMIT, deps);
    expect(kindOf(result)).toBe("no-project");
    expect(calls).toEqual([]);
  });

  it("does not send to a CTO on DAEX Free Models, which answer only while the chat is open", async () => {
    const { deps, calls } = harness({ modelId: "opencode/ade-free/deepseek-v4.1-flash" });
    const result = await sendQuickPromptToCto(SUBMIT, deps);
    expect(kindOf(result)).toBe("cto-free-models");
    expect(calls.map((entry) => entry.call)).toEqual(["resolveCtoHome", "ensureSession"]);
  });

  // "Not sent" only when nothing could have reached the CTO; anything after
  // the send call is "couldn't confirm" (the box then offers the CTO first).
  it.each<[string, Parameters<typeof harness>[0], string, boolean]>([
    ["a file the CTO's computer refused", { saveError: new Error("disk full") }, "attachment-failed", false],
    ["a send that timed out after it landed", { sends: ["landed-then-timeout"] }, "send-unconfirmed", true],
    ["a send that failed for another reason", { sends: [new Error("socket closed")] }, "send-unconfirmed", true],
    ["a full steer queue", { sends: [TURN_ACTIVE], steers: ["queue_full"] }, "queue-full", false],
    ["a steer with no answer", { sends: [TURN_ACTIVE], steers: [new Error("socket closed")] }, "steer-unconfirmed", true],
  ])("%s: %s", async (_name, options, kind, unconfirmed) => {
    const { deps } = harness(options);
    const result = await sendQuickPromptToCto(SUBMIT, deps);
    expect(kindOf(result)).toBe(kind);
    expect(!result.ok && quickPromptSendUnconfirmed(result.error.kind)).toBe(unconfirmed);
  });

  // A retry after an unclear failure must not put the message in front of a
  // full-auto agent twice.
  it("sends a retry with the same send id, so a send that landed is not repeated", async () => {
    const { deps, calls, delivered } = harness({ sends: ["landed-then-timeout"] });
    expect(kindOf(await sendQuickPromptToCto(SUBMIT, deps))).toBe("send-unconfirmed");
    expect(kindOf(await sendQuickPromptToCto(SUBMIT, deps))).toBe("sent");
    const ids = calls.filter((entry) => entry.call === "send").map((entry) => (entry.args as { clientSendId?: string }).clientSendId);
    expect(ids).toEqual(["send-1", "send-1"]);
    expect(delivered).toEqual(["send:Why is CI red?"]);
  });

  it("never steers the same message again after a steer with no answer", async () => {
    const { deps, delivered } = harness({ sends: [TURN_ACTIVE, TURN_ACTIVE], steers: [new Error("socket closed"), "ok"] });
    expect(kindOf(await sendQuickPromptToCto(SUBMIT, deps))).toBe("steer-unconfirmed");
    expect(kindOf(await sendQuickPromptToCto(SUBMIT, deps))).toBe("steer-unconfirmed");
    expect(delivered).toEqual([]);
    // An edited message has a new id, and goes.
    expect(kindOf(await sendQuickPromptToCto({ ...SUBMIT, text: "Why is CI red now?", clientSendId: "send-2" }, deps))).toBe("sent");
  });

  // As the Work composer does: the turn ended between the send and the steer.
  // Nothing was steered, so a later retry is a plain send the brain dedupes.
  it("sends once more, with the same id, when the turn ended before the steer", async () => {
    const { deps, calls, delivered } = harness({ sends: [TURN_ACTIVE, "ok"], steers: [NO_TURN_TO_STEER] });
    expect(kindOf(await sendQuickPromptToCto(SUBMIT, deps))).toBe("sent");
    expect(calls.map((entry) => entry.call).filter((call) => call === "send" || call === "steer")).toEqual(["send", "steer", "send"]);
    expect(kindOf(await sendQuickPromptToCto(SUBMIT, deps))).toBe("sent");
    expect(delivered).toEqual(["send:Why is CI red?"]);
  });

  // A steer the CTO's queue dropped was not delivered: the same message may go again.
  it("lets a message go again after a full steer queue dropped it", async () => {
    const { deps, delivered } = harness({ sends: [TURN_ACTIVE, TURN_ACTIVE], steers: ["queue_full", "ok"] });
    expect(kindOf(await sendQuickPromptToCto(SUBMIT, deps))).toBe("queue-full");
    expect(kindOf(await sendQuickPromptToCto(SUBMIT, deps))).toBe("sent");
    expect(delivered).toEqual(["steer:Why is CI red?"]);
  });

  // Main gave up waiting (90 s) while the steer was still out, and the box
  // asked again: the second ask never reaches the CTO.
  it("marks a message before it steers it, and refuses the same message while it is on its way", async () => {
    const { deps, delivered, unconfirmedSteers, releaseSteer } = harness({ sends: [TURN_ACTIVE, TURN_ACTIVE], steers: ["hang", "ok"] });
    const first = sendQuickPromptToCto(SUBMIT, deps);
    await vi.waitFor(() => expect(unconfirmedSteers.has("send-1")).toBe(true));
    expect(kindOf(await sendQuickPromptToCto(SUBMIT, deps))).toBe("send-in-flight");
    releaseSteer();
    expect(kindOf(await first)).toBe("sent");
    expect(kindOf(await sendQuickPromptToCto(SUBMIT, deps))).toBe("steer-unconfirmed");
    expect(delivered).toEqual(["steer:Why is CI red?"]);
  });
});

describe("ctoHomeAnswerForSend", () => {
  const ready: CtoHomeAnswer = { status: "ready", pin: HOME_PIN, machineName: "Mac Studio" };

  // The person switched project tabs while a send waited for the CTO's home:
  // the probe now answers for the other project, whose CTO must not get it.
  it.each<[string, string | null, string | null, CtoHomeAnswer]>([
    ["the project the send was made in", "project:ade", "project:ade", ready],
    ["another project", "project:ade", "project:website", { status: "project-changed" }],
  ])("an answer for %s", (_name, sentFrom, answeredFor, expected) => {
    expect(ctoHomeAnswerForSend(ready, sentFrom, answeredFor)).toEqual(expected);
  });
});

describe("the box's context and send binding", () => {
  // An older context request answered late never replaces a newer answer, so
  // the box never shows one project while a send would carry another.
  it("shows only the latest context request's answer", () => {
    const requests = createQuickPromptContextRequests();
    const shownBeforeHide = requests.begin();
    const shownAgain = requests.begin();
    expect(requests.isCurrent(shownBeforeHide)).toBe(false);
    expect(requests.isCurrent(shownAgain)).toBe(true);
  });

  const failure = (kind: QuickPromptError["kind"]): QuickPromptResult => ({ ok: false, error: { kind, message: "x" } });
  const newId = () => "send-2";

  // A retry keeps the id and the project of its first attempt, whatever the
  // box shows now; a new message takes the project shown.
  it.each<[string, QuickPromptSendBinding | null, string | null, QuickPromptSendBinding | null]>([
    ["a new message takes the project shown", null, "/website", { clientSendId: "send-2", projectKey: "/website", mayHaveGone: false }],
    ["a retry keeps its first project", { clientSendId: "send-1", projectKey: "/repo", mayHaveGone: true }, "/website", { clientSendId: "send-1", projectKey: "/repo", mayHaveGone: true }],
    ["nothing shown, nothing sent", null, null, null],
  ])("%s", (_name, binding, shown, expected) => {
    expect(quickPromptBindingForSend(binding, shown, newId)).toEqual(expected);
  });

  // After a failure the binding stays (marked) wherever the message may have
  // gone, so it stays with that project until an edit; a message that surely
  // went nowhere is free to take the project shown next.
  it.each<[string, QuickPromptSendBinding, QuickPromptResult, QuickPromptSendBinding | null]>([
    ["unconfirmed: kept and marked", { clientSendId: "send-1", projectKey: "/repo", mayHaveGone: false }, failure("send-unconfirmed"), { clientSendId: "send-1", projectKey: "/repo", mayHaveGone: true }],
    ["refused for another project after it may have gone: kept", { clientSendId: "send-1", projectKey: "/repo", mayHaveGone: true }, failure("project-changed"), { clientSendId: "send-1", projectKey: "/repo", mayHaveGone: true }],
    ["refused for another project, never sent: dropped", { clientSendId: "send-1", projectKey: "/repo", mayHaveGone: false }, failure("project-changed"), null],
  ])("%s", (_name, binding, result, expected) => {
    expect(quickPromptBindingAfterResult(binding, result)).toEqual(expected);
  });
});

describe("quickPromptMaySendAgain", () => {
  // The box's own rule, so it holds whichever window sends next: a plain send
  // may repeat with the same id (the brain dedupes it); anything that may have
  // gone out as a steer never goes again as it is.
  it.each<[string, Pick<QuickPromptError, "kind" | "steerAttempted">, boolean]>([
    ["not sent: the CTO is waking", { kind: "cto-waking" }, true],
    ["a plain send with no answer", { kind: "send-unconfirmed" }, true],
    ["a send whose host may have steered", { kind: "send-unconfirmed", steerAttempted: true }, false],
    ["an unanswered steer", { kind: "steer-unconfirmed", steerAttempted: true }, false],
    ["a message still on its way", { kind: "send-in-flight", steerAttempted: true }, false],
    ["no answer in 90 s", { kind: "timed-out", steerAttempted: true }, false],
    ["the window closed mid-send", { kind: "window-closed", steerAttempted: true }, false],
  ])("%s: %s", (_name, error, may) => {
    expect(quickPromptMaySendAgain(error)).toBe(may);
  });
});

describe("ctoHomeAnswerFromState", () => {
  const state = (over: Partial<Parameters<typeof ctoHomeAnswerFromState>[0]>): Parameters<typeof ctoHomeAnswerFromState>[0] => ({
    status: "ready",
    accountRead: "confirmed",
    pin: HOME_PIN,
    homeName: "Mac Studio",
    offlineReason: null,
    ...over,
  });

  // This computer's record shows first and can be stale (the home moved on
  // another device): a send waits for the account's own read, and a read
  // that broke never falls back to the local record.
  it.each<[string, Parameters<typeof ctoHomeAnswerFromState>[0], CtoHomeAnswer | null]>([
    ["this computer's stale record, before the account answered", state({ accountRead: "pending", pin: OLD_HOME_PIN, homeName: "Laptop" }), null],
    ["the account's answer", state({}), { status: "ready", pin: HOME_PIN, machineName: "Mac Studio" }],
    ["a failed account read over a local record", state({ accountRead: "failed", pin: OLD_HOME_PIN }), { status: "unconfirmed" }],
    ["no account to ask (signed out): the local record, as on the CTO page", state({ accountRead: "none" }), { status: "ready", pin: HOME_PIN, machineName: "Mac Studio" }],
    ["the machine list still arriving", state({ status: "loading", pin: null }), null],
    ["no home chosen", state({ status: "choose", pin: null }), { status: "choose" }],
  ])("%s", (_name, home, answer) => {
    expect(ctoHomeAnswerFromState(home)).toEqual(answer);
  });
});
