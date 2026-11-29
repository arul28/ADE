/* @vitest-environment jsdom */

import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentChatContextAttachment, ChatLaunchSnapshot, OpenProjectBinding } from "../../../../shared/types";
import { UnsupportedRemoteCommandError } from "../../../webclient/adapter/infra/commandCaller";
import {
  applyChatLaunchSnapshot,
  buildOptimisticChatLaunchSnapshot,
  getChatLaunchEntry,
  insertOptimisticChatLaunch,
  registerChatLaunchLocalRecord,
  removeChatLaunch,
  resetChatLaunchStoreForTests,
} from "../../../state/chatLaunchStore";
import { cancelChatLaunch, isChatLaunchUnsupportedError, queueChatLaunchMessage, startChatLaunch } from "./chatLaunchActions";
import {
  resetChatLaunchDraftRestoreForTests,
  subscribeChatLaunchClosed,
  useChatLaunchDraftRestore,
  type ChatLaunchClosedNotice,
} from "./chatLaunchDraftRestore";
import { selectKnownLaunchSessionIds } from "./chatLaunchSynthetic";

const projectPinOnMachine = vi.hoisted(() => vi.fn());
vi.mock("../../../lib/machineConnect", async (importOriginal) => ({ ...(await importOriginal<object>()), projectPinOnMachine }));
vi.mock("../../../state/cloudSavedChats", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isCloudPin: (pin: OpenProjectBinding | null | undefined) => pin?.kind === "remote",
  cloudConnectionMachineKey: () => "cloud-machine-1",
}));

describe("isChatLaunchUnsupportedError", () => {
  it("recognises the rejections an older runtime actually sends", () => {
    for (const message of [
      "Remote ADE service method ade/actions/call failed (code -32602): action_not_callable: Action 'chat.startLaunch' is not callable.",
      "Error invoking remote method 'ade.remoteRuntime.callAction': Error: action_not_exposed: Action 'chat.startLaunch' is not exposed through ADE actions.",
      "Action 'chat.startLaunch' is not callable.",
      "Remote ADE service method run_ade_action failed (code -32601): Unknown ADE action: chat.startLaunch",
      "New-lane launch action 'chat.startLaunch' is unavailable on the connected ADE host.",
    ]) {
      expect(isChatLaunchUnsupportedError(new Error(message)), message).toBe(true);
    }
    expect(isChatLaunchUnsupportedError(new UnsupportedRemoteCommandError("chat.startLaunch"))).toBe(true);
  });

  it("treats every other rejection as a real launch failure", () => {
    for (const message of [
      "The ADE runtime on this machine stopped responding.",
      "Remote ADE service method ade/actions/call failed (code -32000): Creating lanes is not allowed while the project is read-only.",
      "Model 'x' is not supported by this provider.",
      "Unsupported attachment type.",
      "New-lane launches need a connected ADE runtime. Reconnect the machine and try again.",
    ]) {
      expect(isChatLaunchUnsupportedError(new Error(message)), message).toBe(false);
    }
  });
});

describe("queueChatLaunchMessage", () => {
  const BINDING: OpenProjectBinding = { kind: "local", key: "local:/p", rootPath: "/p", displayName: "p" };
  const ARGS = { kind: "chat" as const, mode: "foreground" as const, launchId: "launch-q", prompt: "Fix the login redirect" };

  function hostSnapshot(overrides: Partial<ChatLaunchSnapshot> = {}): ChatLaunchSnapshot {
    return {
      ...buildOptimisticChatLaunchSnapshot({
        launch: { ...ARGS, laneId: "lane-q", laneName: "Fix Login Redirect" },
        includeFetch: false,
      }),
      sequence: 1,
      ...overrides,
    };
  }

  function queuedTexts(): string[] {
    return getChatLaunchEntry("launch-q")?.snapshot.queuedMessages.map((message) => message.text) ?? [];
  }

  let resolveStart: (snapshot: ChatLaunchSnapshot) => void;
  let api: { start: ReturnType<typeof vi.fn>; queueMessage: ReturnType<typeof vi.fn> };
  let hostQueue: ChatLaunchSnapshot["queuedMessages"];

  beforeEach(() => {
    hostQueue = [];
    api = {
      start: vi.fn(() => new Promise<ChatLaunchSnapshot>((resolve) => { resolveStart = resolve; })),
      queueMessage: vi.fn(async (args: { text: string }) => {
        hostQueue = [...hostQueue, { id: `host-${hostQueue.length + 1}`, text: args.text, createdAt: "2026-09-22T10:00:05.000Z" }];
        return hostSnapshot({ sequence: 2 + hostQueue.length, queuedMessages: hostQueue });
      }),
    };
    (window as unknown as { ade: unknown }).ade = { chatLaunch: api };
    registerChatLaunchLocalRecord("launch-q", { args: ARGS, pin: BINDING, draftSnapshot: null, cli: null });
    insertOptimisticChatLaunch(BINDING, hostSnapshot({ sequence: 0 }));
  });

  afterEach(() => {
    resetChatLaunchStoreForTests();
    delete (window as unknown as { ade?: unknown }).ade;
  });

  it("holds messages typed before the host accepted the launch, then sends them in order", async () => {
    const started = startChatLaunch("launch-q");
    const first = queueChatLaunchMessage("launch-q", { text: "first" });
    const second = queueChatLaunchMessage("launch-q", { text: "second" });
    await Promise.resolve();
    // Nothing reaches the host yet (it would answer "Launch not found"); the bubbles show.
    expect(api.queueMessage).not.toHaveBeenCalled();
    expect(queuedTexts()).toEqual(["first", "second"]);

    resolveStart(hostSnapshot({ sequence: 1 }));
    await Promise.all([started, first, second]);

    expect(api.queueMessage.mock.calls.map((call) => (call[0] as { text: string }).text)).toEqual(["first", "second"]);
    expect(api.queueMessage).toHaveBeenCalledWith(expect.objectContaining({ launchId: "launch-q" }), BINDING);
    // The host's copies replaced the stand-ins.
    expect(getChatLaunchEntry("launch-q")?.snapshot.queuedMessages.map((message) => message.id)).toEqual(["host-1", "host-2"]);
  });

  it("keeps a held bubble through host snapshots that do not carry it yet", async () => {
    const started = startChatLaunch("launch-q");
    const pending = queueChatLaunchMessage("launch-q", { text: "held" });
    // A launch event lands before `start` answers: the held message stays on screen.
    applyChatLaunchSnapshot(BINDING, hostSnapshot({ sequence: 1 }));
    expect(queuedTexts()).toEqual(["held"]);
    resolveStart(hostSnapshot({ sequence: 1 }));
    await Promise.all([started, pending]);
    expect(queuedTexts()).toEqual(["held"]);
    expect(api.queueMessage).toHaveBeenCalledTimes(1);
  });

  it("drops the bubble and rejects when the host refuses the message", async () => {
    applyChatLaunchSnapshot(BINDING, hostSnapshot({ sequence: 1 }));
    api.queueMessage.mockRejectedValueOnce(new Error("Launch not found"));
    await expect(queueChatLaunchMessage("launch-q", { text: "lost?" })).rejects.toThrow("Launch not found");
    expect(queuedTexts()).toEqual([]);
  });

  // A current host marks every snapshot (`keepsIssueContext`); an older one
  // drops the issues and still queues the words, or sends them straight on.
  it.each([
    { host: "an older brain", current: false, issues: true, kept: false },
    { host: "an older brain that sent it straight to the chat", current: false, issues: true, kept: false, direct: true },
    { host: "a current brain", current: true, issues: true, kept: true },
    { host: "an older brain", current: false, issues: false, kept: true },
  ])("tells the composer whether $host kept the issues (issues sent: $issues)", async ({ current, issues, kept, direct }) => {
    applyChatLaunchSnapshot(BINDING, hostSnapshot({ sequence: 1 }));
    api.queueMessage.mockImplementationOnce(async (args: { text: string; clientSendId: string; contextAttachments?: AgentChatContextAttachment[] }) => {
      if (!direct) {
        hostQueue = [...hostQueue, {
          id: current ? args.clientSendId : "host-1",
          text: args.text,
          ...(current ? { contextAttachments: args.contextAttachments } : {}),
          createdAt: "2026-09-22T10:00:05.000Z",
        }];
      }
      const { keepsIssueContext: _marker, ...older } = hostSnapshot({ sequence: 3, queuedMessages: hostQueue });
      return current ? hostSnapshot({ sequence: 3, queuedMessages: hostQueue }) : older;
    });
    const issue = { type: "linear_issue", issue: { id: "i-1", identifier: "ADE-1", title: "Fix it" }, source: "manual" } as AgentChatContextAttachment;
    const result = await queueChatLaunchMessage("launch-q", { text: "also this", ...(issues ? { contextAttachments: [issue] } : {}) });
    expect(result).toEqual({ issueContextKept: kept });
  });

  it("rejects a held message when the launch is deleted before the host accepted it", async () => {
    const pending = queueChatLaunchMessage("launch-q", { text: "held" });
    removeChatLaunch("launch-q");
    await expect(pending).rejects.toThrow(/cancelled before the message could be sent/);
    expect(api.queueMessage).not.toHaveBeenCalled();
  });
});

describe("selectKnownLaunchSessionIds", () => {
  const source = (bindingKey: string, overrides: Partial<ChatLaunchSnapshot> = {}) => ({
    bindingKey,
    binding: null,
    snapshot: {
      ...buildOptimisticChatLaunchSnapshot({
        launch: { kind: "chat", mode: "foreground", launchId: `launch-${bindingKey}`, laneId: "lane-1", laneName: "L", prompt: "p" },
        includeFetch: false,
      }),
      ...overrides,
    } as ChatLaunchSnapshot,
  });

  it("keeps a live chat launch's session id after its roster row has delisted", () => {
    const live = source("local:/p");
    // `agentStarted` makes shouldListChatLaunchRow false; the id must survive the hand-off.
    const completed = source("local:/p", { phase: "completed", agentStarted: true });
    const ids = selectKnownLaunchSessionIds([live, completed], "local:/p", new Set());
    expect(ids.has(live.snapshot.sessionId!)).toBe(true);
    expect(ids.has(completed.snapshot.sessionId!)).toBe(true);
  });

  it("drops cancelled launches and non-chat launches", () => {
    const cancelled = source("local:/p", { phase: "cancelled" });
    const cli = source("local:/p", { kind: "cli" });
    expect(selectKnownLaunchSessionIds([cancelled, cli], "local:/p", new Set()).size).toBe(0);
  });

  it("scopes to the active binding and the same project's other bindings", () => {
    const mine = source("local:/p");
    const sameProject = source("remote:studio:p");
    const other = source("local:/other");
    const ids = selectKnownLaunchSessionIds([mine, sameProject, other], "local:/p", new Set(["remote:studio:p"]));
    expect(ids.has(mine.snapshot.sessionId!)).toBe(true);
    expect(ids.has(sameProject.snapshot.sessionId!)).toBe(true);
    expect(ids.has(other.snapshot.sessionId!)).toBe(false);
  });
});

describe("cancelChatLaunch", () => {
  const BINDING: OpenProjectBinding = { kind: "local", key: "local:/p", rootPath: "/p", displayName: "p" };

  afterEach(() => {
    resetChatLaunchStoreForTests();
    resetChatLaunchDraftRestoreForTests();
    delete (window as unknown as { ade?: unknown }).ade;
  });

  it("hands the prompt back before the host cancel finishes, and closes the tab only after it accepts", async () => {
    let releaseCancel: (snapshot: ChatLaunchSnapshot) => void = () => {};
    const cancel = vi.fn(() => new Promise<ChatLaunchSnapshot>((resolve) => {
      releaseCancel = resolve;
    }));
    (window as unknown as { ade: unknown }).ade = { chatLaunch: { cancel } };
    const snapshot = buildOptimisticChatLaunchSnapshot({
      launch: {
        kind: "cli",
        mode: "background",
        launchId: "launch-cancel",
        laneId: "lane-cancel",
        laneName: "Schedule Wakeup",
        prompt: "Please schedule a wakeup",
      },
      includeFetch: true,
    });
    applyChatLaunchSnapshot(BINDING, snapshot);
    const notices: ChatLaunchClosedNotice[] = [];
    const unsubscribe = subscribeChatLaunchClosed((notice) => notices.push(notice));
    const restore = renderHook(() => useChatLaunchDraftRestore("cli"));
    try {
      let pending!: Promise<void>;
      act(() => {
        pending = cancelChatLaunch("launch-cancel");
      });
      expect(restore.result.current?.launchId).toBe("launch-cancel");
      expect(restore.result.current?.prompt.text).toBe("Please schedule a wakeup");
      expect(notices).toEqual([]);
      expect(cancel).toHaveBeenCalledWith({ launchId: "launch-cancel" }, BINDING);
      releaseCancel({ ...snapshot, phase: "cancelled", sequence: snapshot.sequence + 1 });
      await pending;
      expect(notices).toEqual([
        { launchId: "launch-cancel", sessionId: null, kind: "cli", restoresPrompt: false },
        { launchId: "launch-cancel", sessionId: null, kind: "cli", restoresPrompt: true },
      ]);
    } finally {
      unsubscribe();
      restore.unmount();
    }
  });

  it("keeps the launch tab and drops the restored prompt when the host says the agent already started", async () => {
    const cancel = vi.fn(async () => {
      throw new Error("This chat already started — delete its lane from the lane menu instead.");
    });
    (window as unknown as { ade: unknown }).ade = { chatLaunch: { cancel } };
    const snapshot = buildOptimisticChatLaunchSnapshot({
      launch: {
        kind: "chat",
        mode: "foreground",
        launchId: "launch-cancel",
        laneId: "lane-cancel",
        laneName: "Fix Login",
        prompt: "Fix the login redirect",
      },
      includeFetch: true,
    });
    applyChatLaunchSnapshot(BINDING, snapshot);
    const notices: ChatLaunchClosedNotice[] = [];
    const unsubscribe = subscribeChatLaunchClosed((notice) => notices.push(notice));
    const restore = renderHook(() => useChatLaunchDraftRestore("chat"));
    try {
      await expect(cancelChatLaunch("launch-cancel")).rejects.toThrow(/already started/);
      expect(notices).toEqual([]);
      expect(restore.result.current).toBeNull();
      expect(getChatLaunchEntry("launch-cancel")?.snapshot.phase).not.toBe("cancelled");
    } finally {
      unsubscribe();
      restore.unmount();
    }
  });
});

describe("a launch refused because its DAEX Cloud computer is going to sleep", () => {
  // The start waits for the wake and goes again with the same launch id. A Cancel
  // meanwhile must never leave a chat running on the computer that just woke.
  const ASLEEP: OpenProjectBinding = { kind: "remote", key: "remote:cloud-1:p", targetId: "cloud-1", projectId: "p", rootPath: "/p", displayName: "p", runtimeName: "Cloud box" } as OpenProjectBinding;
  const WOKEN: OpenProjectBinding = { ...ASLEEP, key: "remote:cloud-1b:p", targetId: "cloud-1b" } as OpenProjectBinding;
  const ARGS = { kind: "chat" as const, mode: "foreground" as const, launchId: "launch-sleep", prompt: "Fix the login redirect" };
  const refused = () => new Error("computer_sleeping: This DAEX Cloud computer is going to sleep.");

  function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((r) => { resolve = r; });
    return { promise, resolve };
  }

  let api: { start: ReturnType<typeof vi.fn>; cancel: ReturnType<typeof vi.fn> };
  beforeEach(() => {
    vi.useFakeTimers();
    api = { start: vi.fn(), cancel: vi.fn(async () => null) };
    (window as unknown as { ade: unknown }).ade = { chatLaunch: api };
    registerChatLaunchLocalRecord("launch-sleep", { args: ARGS, pin: ASLEEP, draftSnapshot: null, cli: null });
    insertOptimisticChatLaunch(ASLEEP, buildOptimisticChatLaunchSnapshot({ launch: { ...ARGS, laneId: "lane-s", laneName: "Fix Login" }, includeFetch: false }));
  });
  afterEach(() => {
    vi.useRealTimers();
    projectPinOnMachine.mockReset();
    resetChatLaunchStoreForTests();
    resetChatLaunchDraftRestoreForTests();
    delete (window as unknown as { ade?: unknown }).ade;
  });

  it("starts nothing on the woken computer when the person cancels while it wakes", async () => {
    const waking = deferred<{ address: unknown; pin: OpenProjectBinding }>();
    api.start.mockRejectedValueOnce(refused());
    projectPinOnMachine.mockReturnValueOnce(waking.promise);
    const outcome = startChatLaunch("launch-sleep");
    await vi.advanceTimersByTimeAsync(4_000);
    expect(projectPinOnMachine).toHaveBeenCalledTimes(1);
    await cancelChatLaunch("launch-sleep");
    waking.resolve({ address: {}, pin: WOKEN });
    await outcome;
    expect(api.start).toHaveBeenCalledTimes(1);
    expect(api.start).not.toHaveBeenCalledWith(ARGS, WOKEN);
  });

  it("cancels the launch on the woken computer when the person cancels while its start is out", async () => {
    const starting = deferred<ChatLaunchSnapshot>();
    api.start.mockRejectedValueOnce(refused()).mockReturnValueOnce(starting.promise);
    projectPinOnMachine.mockResolvedValueOnce({ address: {}, pin: WOKEN });
    const outcome = startChatLaunch("launch-sleep");
    await vi.advanceTimersByTimeAsync(4_000);
    expect(api.start).toHaveBeenLastCalledWith(ARGS, WOKEN);
    await cancelChatLaunch("launch-sleep");
    starting.resolve(buildOptimisticChatLaunchSnapshot({ launch: { ...ARGS, laneId: "lane-s", laneName: "Fix Login" }, includeFetch: false }));
    await outcome;
    expect(api.cancel).toHaveBeenCalledWith({ launchId: "launch-sleep" }, WOKEN);
  });
});
