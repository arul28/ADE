import { describe, expect, it } from "vitest";
import type { OpenProjectBinding } from "../../../shared/types";
import type { QuickPromptSubmit } from "../../../shared/quickPrompt";
import { sendQuickPromptToCto, type CtoHomeAnswer, type QuickPromptCtoDeps } from "./quickPromptCtoSend";

/** The tab is bound to this computer's checkout; the CTO lives on the Mac Studio. */
const TAB_PIN = { kind: "local", key: "local:/repo", rootPath: "/repo" } as unknown as OpenProjectBinding;
const HOME_PIN = {
  kind: "remote",
  key: "remote:studio:proj-1",
  targetId: "studio",
  projectId: "proj-1",
  rootPath: "/Users/me/repo",
} as unknown as OpenProjectBinding;

const SUBMIT: QuickPromptSubmit = {
  target: { kind: "cto" },
  text: "Why is CI red?",
  files: [{ name: "shot.png", mimeType: "image/png", dataBase64: "iVBORw0KGgo=", size: 8 }],
};

type Call = { call: string; pin: string; args?: unknown };

function harness(options: {
  home?: CtoHomeAnswer;
  project?: QuickPromptCtoDeps["project"];
  sendError?: Error;
  modelId?: string | null;
} = {}) {
  const calls: Call[] = [];
  const pinOf = (pin: OpenProjectBinding) => pin.key;
  const deps: QuickPromptCtoDeps = {
    project: options.project === undefined ? { name: "ADE", binding: TAB_PIN } : options.project,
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
        return { path: "/Users/me/.ade/tmp/shot.png" };
      },
      send: async (args, pin) => {
        calls.push({ call: "send", pin: pinOf(pin), args });
        if (options.sendError) throw options.sendError;
      },
      steer: async (args, pin) => {
        calls.push({ call: "steer", pin: pinOf(pin), args });
        return { steerId: "steer-1", queued: false };
      },
    },
    newClientSendId: () => "send-1",
  };
  return { deps, calls };
}

describe("sendQuickPromptToCto", () => {
  // The routing contract: every machine call goes to the CTO's home, never to
  // the machine the tab happens to be bound to.
  it.each<[string, Error | undefined, string]>([
    ["an idle CTO gets a send", undefined, "send"],
    ["a CTO mid-turn gets the message as a steer from the person", new Error("A turn is already active for this session."), "steer"],
  ])("%s, on the CTO home's pin only", async (_name, sendError, delivered) => {
    const { deps, calls } = harness({ sendError });
    const result = await sendQuickPromptToCto(SUBMIT, deps);

    expect(result).toEqual({
      ok: true,
      sent: { target: { kind: "cto" }, sessionId: "cto-session", projectName: "ADE", machineName: "Mac Studio" },
    });
    const machineCalls = calls.filter((entry) => entry.call !== "resolveCtoHome");
    expect(machineCalls.map((entry) => entry.pin)).not.toContain(TAB_PIN.key);
    expect(new Set(machineCalls.map((entry) => entry.pin))).toEqual(new Set([HOME_PIN.key]));
    const message = calls.find((entry) => entry.call === delivered)!.args as Record<string, unknown>;
    expect(message).toMatchObject({
      sessionId: "cto-session",
      text: "Why is CI red?",
      attachments: [{ path: "/Users/me/.ade/tmp/shot.png", type: "image" }],
    });
    if (delivered === "steer") expect(message.sentByUser).toBe(true);
  });

  // Not ready means nothing reaches any machine: no guess at where the CTO is.
  it.each<[string, CtoHomeAnswer, string]>([
    ["no home chosen yet", { status: "choose" }, "cto-not-set-up"],
    ["the home is offline", { status: "offline", machineName: "Mac Studio", reason: "Mac Studio is offline." }, "cto-offline"],
    ["the home did not resolve in time", { status: "timeout" }, "cto-not-ready"],
  ])("refuses when %s, and calls no machine", async (_name, home, kind) => {
    const { deps, calls } = harness({ home });
    const result = await sendQuickPromptToCto(SUBMIT, deps);
    expect(result.ok ? null : result.error.kind).toBe(kind);
    expect(calls.map((entry) => entry.call)).toEqual(["resolveCtoHome"]);
  });

  it("refuses with no project open, before asking where the CTO is", async () => {
    const { deps, calls } = harness({ project: null });
    const result = await sendQuickPromptToCto(SUBMIT, deps);
    expect(result.ok ? null : result.error.kind).toBe("no-project");
    expect(calls).toEqual([]);
  });

  it("does not send to a CTO on DAEX Free Models, which answer only while the chat is open", async () => {
    const { deps, calls } = harness({ modelId: "opencode/ade-free/deepseek-v4.1-flash" });
    const result = await sendQuickPromptToCto(SUBMIT, deps);
    expect(result.ok ? null : result.error.kind).toBe("cto-free-models");
    expect(calls.map((entry) => entry.call)).toEqual(["resolveCtoHome", "ensureSession"]);
  });
});
