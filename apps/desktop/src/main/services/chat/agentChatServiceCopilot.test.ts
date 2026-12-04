import {
  AgentChatEventEnvelope,
  createService,
  flushAllQueuedTranscriptWrites,
  fs,
  mockState,
  path,
  tmpHomeRoot,
  waitFor,
} from "./agentChatService.testHarness";
import { describe, expect, it, vi } from "vitest";
import { AdeExpectedError } from "../../../shared/expectedError";
import { connectSentry } from "../../../shared/sentry/capture";
import { replaceDynamicCopilotModelDescriptors } from "../../../shared/modelRegistry";
import { copilotSdkModelDescriptors, invalidateCopilotModelCatalogCache, writeCopilotModelCatalogCache } from "./copilotModelsDiscovery";
import { acquireCopilotSdkConnection } from "./copilotSdkPool";
import { collapseChatTranscriptEvents } from "../../../renderer/components/chat/chatTranscriptRows";

// ---------------------------------------------------------------------------
// GitHub Copilot (SDK provider)
// ---------------------------------------------------------------------------
//
// The SDK worker is faked at its pool. Copilot asks ADE about every tool call
// through `bridge.onPermissionRequest`, and the answer goes straight back to
// Copilot: an approval mapped the wrong way silently denies or silently runs.

type CopilotLevel = "ask" | "assisted" | "auto-edit" | "full-auto";

async function openCopilotChat(level: CopilotLevel) {
  const events: AgentChatEventEnvelope[] = [];
  const harness = createService({ onEvent: (event: AgentChatEventEnvelope) => events.push(event) });
  const session = await harness.service.createSession({
    laneId: "lane-1",
    provider: "copilot",
    model: "auto",
    modelId: "github-copilot/auto",
    copilotPermissionMode: level,
  } as never);
  // A first turn opens the runtime, which wires the bridge Copilot calls.
  await harness.service.sendMessage({ sessionId: session.id, text: "hi" });
  await waitFor(() => events.some((envelope) => envelope.event.type === "done"));
  const bridge = mockState.copilotPooled.bridge;
  const ask = (request: Record<string, unknown>) => bridge.onPermissionRequest(session.id, "waiter-1", request);
  const cards = () => events.filter((envelope) => envelope.event.type === "approval_request");
  return { harness, session, ask, cards };
}

describe("copilot chat runtime", () => {
  it.each([
    // [level, request, user decision on the card (null: no card expected), Copilot gets]
    ["ask", { kind: "shell", fullCommandText: "rm -rf build" }, "accept", { kind: "approve-once" }],
    ["ask", { kind: "shell", fullCommandText: "rm -rf build" }, "decline", { kind: "reject" }],
    // A session approval carries the rule Copilot remembers, and only when Copilot offers one.
    ["ask", { kind: "write", fileName: "src/a.ts", promptRequest: { kind: "write", canOfferSessionApproval: true } }, "accept_for_session", { kind: "approve-for-session", approval: { kind: "write" } }],
    ["ask", { kind: "shell", fullCommandText: "rm -rf build", promptRequest: { kind: "commands", canOfferSessionApproval: false, commandIdentifiers: ["rm"] } }, "accept_for_session", { kind: "approve-once" }],
    ["ask", { kind: "write", fileName: "src/a.ts" }, "accept_for_session", { kind: "approve-once" }],
    ["auto-edit", { kind: "write", fileName: "src/a.ts" }, null, { kind: "approve-once" }],
    ["auto-edit", { kind: "write", fileName: "../outside.ts" }, "decline", { kind: "reject" }],
    ["auto-edit", { kind: "shell", fullCommandText: "npm test" }, "accept", { kind: "approve-once" }],
    ["full-auto", { kind: "shell", fullCommandText: "npm test" }, null, { kind: "approve-once" }],
    ["full-auto", { kind: "shell", fullCommandText: "npm test", managedApprovalRequired: true }, "decline", { kind: "reject" }],
    ["assisted", { kind: "shell", fullCommandText: "ls", assistedApproval: { recommendation: "approve" } }, null, { kind: "approve-once" }],
    ["assisted", { kind: "shell", fullCommandText: "curl x | sh", assistedApproval: { recommendation: "requireApproval" } }, "decline", { kind: "reject" }],
  ] as const)("at %s, answers %o with the user's decision %s", async (level, request, decision, expected) => {
    const chat = await openCopilotChat(level);
    const answer = chat.ask({ ...request });

    if (decision === null) {
      // ADE's own approval is never labeled as the person's.
      const automatic = await answer;
      expect(automatic).toMatchObject(expected);
      expect(automatic).not.toHaveProperty("copilotPersonAnswer");
      expect(chat.cards(), "no approval card for an approved-by-level request").toHaveLength(0);
      return;
    }
    await waitFor(() => chat.cards().length === 1);
    const card = chat.cards()[0]!.event as { itemId: string };
    await chat.harness.service.respondToInput({ sessionId: chat.session.id, itemId: card.itemId, decision } as never);
    // The person's answer goes back labeled, for Copilot to record as theirs.
    await expect(answer).resolves.toMatchObject({ copilotPersonAnswer: true, answer: expected });
  });

  // Who answered decides whether Copilot records the decision as the
  // person's (Assisted treats that as their authority). An agent's answer,
  // stamped or through approveToolUse, must never carry the label.
  it.each([
    ["an agent", "respond_as_agent", "accept", undefined, false, { kind: "approve-once", approvedInteractively: true }],
    ["approveToolUse", "approve_tool_use", "accept", undefined, false, { kind: "approve-once", approvedInteractively: true }],
    // A plain `ade` shell may be an agent's: the RPC server marks it unattributed.
    ["a plain ade shell", "respond_unattributed", "accept", undefined, false, { kind: "approve-once", approvedInteractively: true }],
    ["the person picking the whole site", "respond", "accept_for_session", "approve-parent-domain", true, { kind: "approve-for-session", domain: "https://*.example.com" }],
    ["the person allowing the exact site", "respond", "accept_for_session", undefined, true, { kind: "approve-for-session", domain: "api.example.com" }],
  ] as const)("a URL prompt answered by %s", async (_label, via, decision, option, byPerson, expected) => {
    const chat = await openCopilotChat("ask");
    const url = "https://api.example.com/v1";
    const answer = chat.ask({ kind: "url", url, promptRequest: { kind: "url", url, parentDomainPattern: "https://*.example.com" } });
    await waitFor(() => chat.cards().length === 1);
    const itemId = (chat.cards()[0]!.event as { itemId: string }).itemId;
    const args = { sessionId: chat.session.id, itemId, decision, ...(option ? { answers: { "copilot-permission": [option] } } : {}) };
    if (via === "approve_tool_use") await chat.harness.service.approveToolUse(args as never);
    else await chat.harness.service.respondToInput({
      ...args,
      ...(via === "respond_as_agent" ? { runtimeActor: { kind: "agent", chatSessionId: null } } : {}),
      ...(via === "respond_unattributed" ? { unattributed: true } : {}),
    } as never);
    const result = await answer;
    expect(result).toEqual(byPerson ? { copilotPersonAnswer: true, answer: expected } : expected);
  });

  it("rewinds the exact turn picked, even when another turn reads the same", async () => {
    // Copilot keys its rewind points by each prompt's `user.message` event, and
    // records the prompt with ADE's context ahead of what the user typed. Two
    // turns that end the same way must not be confused: a rewind to the wrong
    // point discards the other turn's file changes.
    const events: AgentChatEventEnvelope[] = [];
    const harness = createService({ onEvent: (event: AgentChatEventEnvelope) => events.push(event) });
    const session = await harness.service.createSession({
      laneId: "lane-1", provider: "copilot", model: "auto", modelId: "github-copilot/auto",
    } as never);
    const sentTurns: Array<{ eventId: string; prompt: string }> = [];
    const send = async (text: string) => {
      const done = events.filter((envelope) => envelope.event.type === "done").length;
      await harness.service.sendMessage({ sessionId: session.id, text });
      await waitFor(() => events.filter((envelope) => envelope.event.type === "done").length === done + 1);
    };
    await send("open the runtime");
    const pooled = mockState.copilotPooled;
    pooled.send.mockImplementation(async (chatId: string, prompt: string) => {
      const eventId = `copilot-user-event-${sentTurns.length + 1}`;
      sentTurns.push({ eventId, prompt });
      queueMicrotask(() => {
        // A hidden skill injection arrives first; it is not the prompt.
        pooled.bridge.onEvent?.(chatId, { type: "user.message", id: `skill-${eventId}`, data: { content: "skill", source: "skill-pdf" } });
        pooled.bridge.onEvent?.(chatId, { type: "user.message", id: eventId, data: { content: `ADE context\n\n${prompt}` } });
        pooled.bridge.onEvent?.(chatId, { type: "session.idle", data: {} });
      });
      return `message-${eventId}`;
    });
    await send("please fix it");
    await send("fix it");
    pooled.request.mockImplementation(async (type: string, payload: { action?: string; eventId?: string }) => {
      if (type !== "rewind") return null;
      if (payload.action === "list") {
        return {
          fileChangeTrackingEnabled: true,
          points: sentTurns.map((turn) => ({ eventId: turn.eventId, userMessage: turn.prompt, canRestoreFiles: true, linesAdded: 1, linesRemoved: 0 })),
        };
      }
      if (payload.action === "preview") return { available: true, files: [{ path: "a.ts", linesAdded: 1, linesRemoved: 0 }] };
      return { outcome: "success", restoredFiles: ["a.ts"], skippedFiles: [] };
    });

    const userMessages = events
      .map((envelope) => envelope.event as { type: string; text?: string; messageId?: string })
      .filter((event) => event.type === "user_message" && event.messageId);
    const fixIt = userMessages.find((event) => event.text === "fix it");
    expect(fixIt?.messageId, "the second turn's ADE message").toBeTruthy();

    const result = await harness.service.rewindFiles({ sessionId: session.id, userMessageId: fixIt!.messageId! });

    expect(result.canRewind).toBe(true);
    const applied = pooled.request.mock.calls.find(([, payload]: [string, { action?: string }]) => payload.action === "apply");
    expect(applied?.[1]).toMatchObject({ eventId: "copilot-user-event-2" });
    expect(result.filesChanged).toEqual(["a.ts"]);
  });

  // The Copilot session reads the context tier when it opens. A tier picked
  // between turns must reach the open session, or the next turn runs on the
  // old window while the picker shows the new one.
  it("sends a context tier picked between turns to the open Copilot session", async () => {
    replaceDynamicCopilotModelDescriptors(copilotSdkModelDescriptors([{
      id: "claude-long",
      name: "Claude Long",
      billing: { tokenPrices: { maxPromptTokens: 128_000, longContext: { maxPromptTokens: 1_000_000 } } },
    }]));
    const events: AgentChatEventEnvelope[] = [];
    const harness = createService({ onEvent: (event: AgentChatEventEnvelope) => events.push(event) });
    const session = await harness.service.createSession({
      laneId: "lane-1", provider: "copilot", model: "claude-long", modelId: "github-copilot/claude-long",
    } as never);
    await harness.service.sendMessage({ sessionId: session.id, text: "open the runtime" });
    await waitFor(() => events.some((envelope) => envelope.event.type === "done"));
    const pooled = mockState.copilotPooled;
    pooled.setModel.mockClear();

    const updated = await harness.service.updateSession({ sessionId: session.id, copilotContextTier: "long_context" });

    expect(updated.copilotContextTier).toBe("long_context");
    expect(pooled.setModel).toHaveBeenCalledTimes(1);
    expect(pooled.setModel).toHaveBeenCalledWith(session.id, "claude-long", undefined, { contextTier: "long_context" });
  });

  // An eligible rate limit is held while Copilot offers Auto. When no one says
  // "yes" (the card never showed, or the turn ended first), the held error is
  // still the turn's error: a turn that reads "completed" never arms the
  // usage-limit resume.
  it("fails the turn with a held rate-limit error that no one switched away from", async () => {
    const events: AgentChatEventEnvelope[] = [];
    const harness = createService({ onEvent: (event: AgentChatEventEnvelope) => events.push(event) });
    const session = await harness.service.createSession({
      laneId: "lane-1", provider: "copilot", model: "auto", modelId: "github-copilot/auto",
    } as never);
    const dones = () => events.filter((envelope) => envelope.event.type === "done");
    await harness.service.sendMessage({ sessionId: session.id, text: "open the runtime" });
    await waitFor(() => dones().length === 1);
    const pooled = mockState.copilotPooled;
    pooled.send.mockImplementation(async (chatId: string) => {
      queueMicrotask(() => {
        pooled.bridge.onEvent?.(chatId, {
          type: "session.error",
          data: { message: "You have hit the rate limit.", errorType: "rate_limit", eligibleForAutoSwitch: true },
        });
        pooled.bridge.onEvent?.(chatId, { type: "session.idle", data: {} });
      });
      return "copilot-message-2";
    });

    await harness.service.sendMessage({ sessionId: session.id, text: "keep going" });
    await waitFor(() => dones().length === 2);

    const done = dones()[1]!.event as { status: string };
    const errors = events
      .map((envelope) => envelope.event as { type: string; message?: string; errorInfo?: { category?: string } })
      .filter((event) => event.type === "error");
    expect(done.status).toBe("failed");
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ message: "You have hit the rate limit.", errorInfo: { category: "rate_limit" } });
  });

  // Runtime 1.0.117's own payloads (SDK 2.0.4; 1.0.112 sends the same): a
  // shell call is a command row with its line and exit code, never Copilot's
  // `<shellId: …>` trailer, and its output once, whether the result repeats the
  // live chunks differently (LF for CRLF, no last newline) or there were none;
  // `view` is a read row of its file.
  it("shows Copilot's shell and view calls as a command and a read of their target", async () => {
    const events: AgentChatEventEnvelope[] = [];
    const harness = createService({ onEvent: (event: AgentChatEventEnvelope) => events.push(event) });
    const session = await harness.service.createSession({
      laneId: "lane-1", provider: "copilot", model: "auto", modelId: "github-copilot/auto",
    } as never);
    const dones = () => events.filter((envelope) => envelope.event.type === "done");
    await harness.service.sendMessage({ sessionId: session.id, text: "open the runtime" });
    await waitFor(() => dones().length === 1);
    const pooled = mockState.copilotPooled;
    const shellId = "call_95d21bbf09d74873b6807d04c5e9cebb";
    const viewId = "call_ac5ab7b16ed24ab8b45643f076a0eddf";
    const linesId = "call_awAOVFQtBwSl8268F52eHckM";
    const quietId = "call_quiet";
    const repeatId = "call_repeat";
    const file = "C:\\Users\\me\\lane\\notes.txt";
    const chunk = (toolCallId: string, text: string, sequence: number) => ({ type: "tool.shell_output", data: { toolCallId, stream: "stdout", text, sequence } });
    const shellDone = (toolCallId: string, shellId: string, content: string) => ({ type: "tool.execution_complete", data: { toolCallId, shellExecution: { exitCode: 0 }, success: true, result: {
      content: `${content}<shellId: ${shellId} completed with exit code 0>`, contents: [{ type: "shell_exit", shellId, exitCode: 0, cwd: "C:\\Users\\me\\lane" }],
    } } });
    pooled.send.mockImplementation(async (chatId: string) => {
      queueMicrotask(() => {
        for (const event of [
          { type: "tool.execution_start", data: { toolCallId: linesId, toolName: "powershell", arguments: { command: "Write-Output one; Start-Sleep -Milliseconds 700; Write-Output two; Start-Sleep -Milliseconds 700; Write-Output three" } } },
          chunk(linesId, "on", 0), chunk(linesId, "e\r\n", 1), chunk(linesId, "two", 2), chunk(linesId, "\r\n", 3), chunk(linesId, "thre", 4), chunk(linesId, "e\r\n", 5),
          shellDone(linesId, "1", "one\ntwo\nthree\n"),
          { type: "tool.execution_start", data: { toolCallId: quietId, toolName: "powershell", arguments: { command: "git rev-parse --short HEAD" } } },
          shellDone(quietId, "2", "aedfdabb5\n"),
          // A chunk that starts with everything shown so far reads as a resend unless it says so.
          { type: "tool.execution_start", data: { toolCallId: repeatId, toolName: "powershell", arguments: { command: "Write-Output x; Write-Output x; Write-Output done" } } },
          chunk(repeatId, "x\n", 0), chunk(repeatId, "x\n", 1), chunk(repeatId, "done\n", 2),
          shellDone(repeatId, "3", "x\nx\ndone\n"),
          { type: "tool.execution_start", data: { toolCallId: shellId, toolName: "powershell", arguments: { command: "echo hello-ade; exit 3", description: "Run requested shell command" }, toolTitle: "Running command", shellToolInfo: { possiblePaths: [], hasWriteFileRedirection: false } } },
          { type: "tool.shell_output", data: { toolCallId: shellId, stream: "stdout", text: "hello-ad", sequence: 0 } },
          { type: "tool.shell_output", data: { toolCallId: shellId, stream: "stdout", text: "e\r\n", sequence: 1 } },
          { type: "tool.execution_complete", data: { toolCallId: shellId, shellExecution: { exitCode: 3 }, success: true, result: {
            content: "hello-ade\n<shellId: 0 completed with exit code 3>", detailedContent: "hello-ade\n<shellId: 0 completed with exit code 3>",
            contents: [{ type: "shell_exit", shellId: "0", exitCode: 3, cwd: "C:\\Users\\me\\lane", outputPreview: "hello-ade\n" }], structuredContent: { shellId: "0" },
          } } },
          { type: "tool.execution_start", data: { toolCallId: viewId, toolName: "view", arguments: { path: file }, toolTitle: "Viewing file" } },
          { type: "tool.execution_complete", data: { toolCallId: viewId, success: true, result: {
            content: "alpha\nbeta\r\n", detailedContent: "\ndiff --git a/C:/Users/me/lane/notes.txt b/C:/Users/me/lane/notes.txt\n@@ -1,3 +1,3 @@\n alpha\n beta\n",
          } } },
          { type: "session.idle", data: {} },
        ]) pooled.bridge.onEvent?.(chatId, event);
      });
      return "copilot-message-2";
    });

    await harness.service.sendMessage({ sessionId: session.id, text: "run it and read it" });
    await waitFor(() => dones().length === 2);

    const rows = events.map((envelope) => envelope.event as Record<string, unknown>);
    const commands = rows.filter((event) => event.type === "command" && event.itemId === shellId);
    expect(commands.at(-1)).toMatchObject({ command: "echo hello-ade; exit 3", exitCode: 3, status: "failed", cwd: "C:\\Users\\me\\lane" });
    expect(rows.some((event) => event.type === "command" && String(event.output).includes("<shellId"))).toBe(false);
    // What the row shows once its running and finished events are merged.
    const shown = collapseChatTranscriptEvents(events);
    const rowOutput = (itemId: string) => shown.flatMap((row) => (
      row.event.type === "work_log_entry" && row.event.entry.itemId === itemId ? [row.event.entry.output] : []
    ));
    expect(rowOutput(shellId)).toEqual(["hello-ade\r\n"]);
    expect(rowOutput(linesId)).toEqual(["one\r\ntwo\r\nthree\r\n"]);
    expect(rowOutput(quietId)).toEqual(["aedfdabb5"]);
    expect(rowOutput(repeatId)).toEqual(["x\nx\ndone\n"]);
    expect(rows.some((event) => event.itemId === shellId && (event.type === "tool_call" || event.type === "tool_result"))).toBe(false);
    expect(rows.find((event) => event.type === "tool_call" && event.itemId === viewId)).toMatchObject({ tool: "Read", args: { path: file } });
    expect(rows.find((event) => event.type === "tool_result" && event.itemId === viewId)).toMatchObject({ tool: "Read", result: "alpha\nbeta\r\n", status: "completed" });
  });

  // Which Copilot failures reach Sentry as issues, and what they carry. The
  // SDK is the process boundary: `connectSentry` takes a fake one. A provider's
  // message can quote the request, so a session error's title is its kind alone.
  it.each([
    ["an unexpected session error", { sessionError: { message: "messages.3 rejected: fix the login bug in auth.ts", errorType: "query", errorCode: "invalid_request_body", statusCode: 400 } },
      { title: "Copilot session error", fingerprint: ["copilot", "session_error", "query", "invalid_request_body"] }],
    ["a rate limit", { sessionError: { message: "You have hit the rate limit.", errorType: "rate_limit" } }, null],
    ["a GitHub outage", { sessionError: { message: "Service unavailable", errorType: "query", statusCode: 503 } }, null],
    ["a send ADE could not make", { sendError: new Error("Copilot SDK send failed: worker refused the attachment") },
      { title: "Copilot SDK send failed: worker refused the attachment", fingerprint: ["copilot", "turn_failed", "Copilot SDK send failed: worker refused the attachment"] }],
    ["an offline send", { sendError: new AdeExpectedError("fetch failed", "network") }, null],
  ] as const)("reports %s to Sentry only when ADE could be at fault", async (_label, trigger, expected) => {
    const captured: Array<{ title: string; fingerprint?: string[]; tags: Record<string, string> }> = [];
    let scope: { fingerprint?: string[]; tags: Record<string, string> } = { tags: {} };
    connectSentry({
      withScope: (callback) => {
        scope = { tags: {} };
        callback({
          setTag: (key, value) => { scope.tags[key] = value; },
          setExtras: () => undefined,
          setFingerprint: (value) => { scope.fingerprint = value; },
          setLevel: () => undefined,
        });
      },
      captureException: (error) => { captured.push({ title: (error as Error).message, fingerprint: scope.fingerprint, tags: scope.tags }); },
      addBreadcrumb: () => undefined,
      logger: { warn: () => undefined, error: () => undefined },
    });
    const events: AgentChatEventEnvelope[] = [];
    const harness = createService({ onEvent: (event: AgentChatEventEnvelope) => events.push(event) });
    const session = await harness.service.createSession({
      laneId: "lane-1", provider: "copilot", model: "auto", modelId: "github-copilot/auto",
    } as never);
    const dones = () => events.filter((envelope) => envelope.event.type === "done");
    await harness.service.sendMessage({ sessionId: session.id, text: "open the runtime" });
    await waitFor(() => dones().length === 1);
    expect(captured, "a clean first turn reports nothing").toHaveLength(0);
    const pooled = mockState.copilotPooled;
    pooled.send.mockImplementation(async (chatId: string) => {
      if ("sendError" in trigger) throw trigger.sendError;
      queueMicrotask(() => {
        pooled.bridge.onEvent?.(chatId, { type: "session.error", data: trigger.sessionError });
        pooled.bridge.onEvent?.(chatId, { type: "session.idle", data: {} });
      });
      return "copilot-message-2";
    });

    await harness.service.sendMessage({ sessionId: session.id, text: "fix the login bug" });
    await waitFor(() => dones().length === 2);

    expect((dones()[1]!.event as { status: string }).status).toBe("failed");
    if (!expected) {
      expect(captured).toHaveLength(0);
      return;
    }
    expect(captured).toHaveLength(1);
    expect(captured[0]).toMatchObject({ title: expected.title, fingerprint: [...expected.fingerprint] });
    expect(captured[0]!.tags).toMatchObject({ provider: "copilot" });
    expect(captured[0]!.title).not.toContain("login bug");
  });

  // A command's password prompt (`onShellAuthenticationRequest`). Copilot
  // promises the answer reaches only the program that asked; DAEX must keep
  // that promise: the password goes back to the worker and nowhere else, not
  // into a chat event, the transcript, the chat's saved state or a log line.
  it("hands a shell password to Copilot and writes it nowhere else", async () => {
    // A fake password, built at runtime so a secret scanner does not read the
    // fixture as a key.
    const secret = ["fake", "shell", "password", "for", "test"].join("-");
    const events: AgentChatEventEnvelope[] = [];
    const harness = createService({ onEvent: (event: AgentChatEventEnvelope) => events.push(event) });
    const session = await harness.service.createSession({
      laneId: "lane-1", provider: "copilot", model: "auto", modelId: "github-copilot/auto",
    } as never);
    await harness.service.sendMessage({ sessionId: session.id, text: "install the package" });
    await waitFor(() => events.some((envelope) => envelope.event.type === "done"));
    const pooled = mockState.copilotPooled;
    const openPrompts = () => events
      .map((envelope) => envelope.event as { type: string; copilotShellAuth?: Array<{ promptId: string }> })
      .filter((event) => event.type === "session_meta_updated" && event.copilotShellAuth !== undefined)
      .at(-1)?.copilotShellAuth;

    const answer = pooled.bridge.onShellAuthRequest(session.id, "shell-waiter-1", {
      program: "sudo", prompt: "[sudo] password for dev:", inputKind: "secret", command: "sudo -A apt install jq", cwd: "/repo",
    });
    await waitFor(() => openPrompts()?.length === 1);
    const [prompt] = harness.service.getCopilotShellAuthPrompts({ sessionId: session.id });
    expect(prompt).toMatchObject({ program: "sudo", inputKind: "secret", prompt: "[sudo] password for dev:" });

    const delivered = harness.service.answerCopilotShellAuthPrompt({ sessionId: session.id, promptId: prompt!.promptId, action: "accept", value: secret });

    expect(delivered).toEqual({ delivered: true });
    await expect(answer).resolves.toEqual({ action: "accept", value: secret });
    expect(openPrompts(), "the card closes once answered").toEqual([]);
    // A second answer to the same prompt goes nowhere.
    expect(harness.service.answerCopilotShellAuthPrompt({ sessionId: session.id, promptId: prompt!.promptId, action: "accept", value: secret })).toEqual({ delivered: false });

    await flushAllQueuedTranscriptWrites();
    expect(JSON.stringify(events), "no chat event carries the password").not.toContain(secret);
    const logged = JSON.stringify(Object.values(harness.logger).map((log) => log.mock.calls));
    expect(logged, "no log line carries the password").not.toContain(secret);
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else files.push(full);
      }
    };
    walk(tmpHomeRoot);
    expect(files.length, "the chat wrote its transcript and state").toBeGreaterThan(0);
    const leaked = files.filter((file) => fs.readFileSync(file).toString("utf8").includes(secret));
    expect(leaked, "no file on disk holds the password").toEqual([]);
  });

  it("keeps Copilot stale after a passive refresh-stale catalog build so opening the Copilot picker loads the account's full model list", async () => {
    const previousCopilotExec = process.env.COPILOT_EXECUTABLE;
    const previousAdeHome = process.env.ADE_HOME;
    const previousCopilotHome = process.env.COPILOT_HOME;
    const testHome = fs.mkdtempSync(path.join(tmpHomeRoot, "copilot-catalog-freshness-"));
    const fakeCopilot = path.join(testHome, "copilot-runtime");
    fs.writeFileSync(fakeCopilot, "#!/bin/sh\nexit 0\n");
    fs.chmodSync(fakeCopilot, 0o755);
    process.env.COPILOT_EXECUTABLE = fakeCopilot;
    process.env.ADE_HOME = testHome;
    process.env.COPILOT_HOME = testHome;
    invalidateCopilotModelCatalogCache();

    const liveModels = [
      { id: "auto", name: "Auto" },
      { id: "claude-opus-5.5", name: "Claude Opus 5.5", modelPickerCategory: "powerful", modelPickerPriceCategory: "high" },
      { id: "gpt-6.2-sol", name: "GPT-6.2 Sol", modelPickerCategory: "powerful", modelPickerPriceCategory: "medium" },
    ];
    const requestMock = vi.fn(async (method: string) => (method === "models" ? { models: liveModels, auto: null } : null));
    const acquireMock = vi.mocked(acquireCopilotSdkConnection);
    const originalImpl = acquireMock.getMockImplementation();
    acquireMock.mockImplementation(async () => ({
      pooled: { request: requestMock } as never,
      generation: 1,
      poolKey: "copilot-catalog-test",
    }));

    const copilotIds = (catalog: Awaited<ReturnType<ReturnType<typeof createService>["service"]["getModelCatalog"]>>) =>
      catalog.groups
        .filter((group) => group.key === "copilot")
        .flatMap((group) => group.providers.flatMap((provider) => provider.subsections.flatMap((sub) => sub.models.map((m) => m.id))));

    try {
      const { service } = createService();

      // Passive cold-start catalog build (default mode: "refresh-stale", no
      // refreshProvider) never probes Copilot and falls back to Auto alone.
      const passive = await service.getModelCatalog({ mode: "refresh-stale" });
      expect(copilotIds(passive)).toEqual(["github-copilot/auto"]);
      expect(requestMock).not.toHaveBeenCalled();

      // Opening the Copilot rail asks refresh-stale for copilot: it must still
      // report stale (not marked fresh by the passive build above).
      const railCheck = await service.getModelCatalog({ mode: "refresh-stale", refreshProvider: "copilot" });
      expect(railCheck.stale).toBe(true);

      // The picker's follow-up force refresh loads the account's full list.
      const forced = await service.getModelCatalog({ mode: "force", refreshProvider: "copilot" });
      expect(copilotIds(forced)).toEqual([
        "github-copilot/auto",
        "github-copilot/claude-opus-5.5",
        "github-copilot/gpt-6.2-sol",
      ]);
      expect(requestMock).toHaveBeenCalledWith("models");

      // Once Copilot's live probe succeeded, a subsequent rail check is fresh.
      const afterProbe = await service.getModelCatalog({ mode: "refresh-stale", refreshProvider: "copilot" });
      expect(afterProbe.stale).toBe(false);
    } finally {
      if (originalImpl) acquireMock.mockImplementation(originalImpl);
      if (previousCopilotExec === undefined) delete process.env.COPILOT_EXECUTABLE;
      else process.env.COPILOT_EXECUTABLE = previousCopilotExec;
      if (previousAdeHome === undefined) delete process.env.ADE_HOME;
      else process.env.ADE_HOME = previousAdeHome;
      if (previousCopilotHome === undefined) delete process.env.COPILOT_HOME;
      else process.env.COPILOT_HOME = previousCopilotHome;
      invalidateCopilotModelCatalogCache();
    }
  });

  it("invalidates the cached chat catalog when Copilot's shared cache updates out-of-band and reuses it without a duplicate SDK probe", async () => {
    const previousCopilotExec = process.env.COPILOT_EXECUTABLE;
    const previousAdeHome = process.env.ADE_HOME;
    const previousCopilotHome = process.env.COPILOT_HOME;
    const testHome = fs.mkdtempSync(path.join(tmpHomeRoot, "copilot-catalog-shared-"));
    const fakeCopilot = path.join(testHome, "copilot-runtime");
    fs.writeFileSync(fakeCopilot, "#!/bin/sh\nexit 0\n");
    fs.chmodSync(fakeCopilot, 0o755);
    process.env.COPILOT_EXECUTABLE = fakeCopilot;
    process.env.ADE_HOME = testHome;
    process.env.COPILOT_HOME = testHome;
    invalidateCopilotModelCatalogCache();

    const requestMock = vi.fn(async (method: string) => (
      method === "models"
        ? { models: [{ id: "auto", name: "Auto" }, { id: "gpt-6-luna", name: "GPT-6 Luna" }], auto: null }
        : null
    ));
    const acquireMock = vi.mocked(acquireCopilotSdkConnection);
    const originalImpl = acquireMock.getMockImplementation();
    acquireMock.mockImplementation(async () => ({
      pooled: { request: requestMock } as never,
      generation: 1,
      poolKey: "copilot-shared-test",
    }));

    const copilotIds = (catalog: Awaited<ReturnType<ReturnType<typeof createService>["service"]["getModelCatalog"]>>) =>
      catalog.groups
        .filter((group) => group.key === "copilot")
        .flatMap((group) => group.providers.flatMap((provider) => provider.subsections.flatMap((sub) => sub.models.map((m) => m.id))));

    try {
      const { service } = createService();
      const initial = await service.getModelCatalog({ mode: "cached" });
      expect(copilotIds(initial)).toEqual(["github-copilot/auto"]);

      // Simulate aiIntegrationService finishing Copilot discovery in the background.
      writeCopilotModelCatalogCache(
        copilotSdkModelDescriptors([
          { id: "auto", name: "Auto" },
          { id: "claude-sonnet-5.5", name: "Claude Sonnet 5.5" },
        ]),
        null,
      );

      const staleCheck = await service.getModelCatalog({ mode: "cached" });
      expect(staleCheck.stale).toBe(true);

      // Automatic stale refresh picks up the freshly saved list with zero extra SDK probes.
      const refreshed = await service.getModelCatalog({ mode: "force", refreshProvider: "copilot" });
      expect(copilotIds(refreshed)).toEqual(["github-copilot/auto", "github-copilot/claude-sonnet-5.5"]);
      expect(requestMock).not.toHaveBeenCalled();

      // An explicit user Refresh always queries Copilot live.
      const userRefreshed = await service.getModelCatalog({ mode: "force", refreshProvider: "copilot", userRefresh: true });
      expect(copilotIds(userRefreshed)).toEqual(["github-copilot/auto", "github-copilot/gpt-6-luna"]);
      expect(requestMock).toHaveBeenCalledTimes(1);
    } finally {
      if (originalImpl) acquireMock.mockImplementation(originalImpl);
      if (previousCopilotExec === undefined) delete process.env.COPILOT_EXECUTABLE;
      else process.env.COPILOT_EXECUTABLE = previousCopilotExec;
      if (previousAdeHome === undefined) delete process.env.ADE_HOME;
      else process.env.ADE_HOME = previousAdeHome;
      if (previousCopilotHome === undefined) delete process.env.COPILOT_HOME;
      else process.env.COPILOT_HOME = previousCopilotHome;
      invalidateCopilotModelCatalogCache();
    }
  });
});
