/* @vitest-environment jsdom */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OpenProjectBinding, TerminalSessionSummary } from "../../shared/types";
import { WOKEN_MACHINE_CONNECT_WAIT_MS } from "../../shared/wokenMachine";
import { useAppStore } from "./appStore";
import { SAVED_CHATS_MACHINE_PREFIX } from "../../shared/cloudSavedChats";
import { markCloudWakeForSend, noteCloudSavedChatsDeleted, refreshCloudSavedChats, savedChatsSettleMachineKey, sendWithCloudWakeMark, settleSavedCloudChats, PartialSavedChatsSettleError } from "./cloudSavedChatsSync";
import { replaceSavedChatLocations } from "./cloudSavedChats";
import { noteCloudLaneMachines } from "./adeCloudLaneIndex";
import { act, renderHook } from "@testing-library/react";
import { useCloudMachines, watchedCloudMachines } from "../components/remoteTargets/useCloudMachines";

const originalAde = globalThis.window.ade;

const bindingOf = (targetId: string) => ({
  kind: "remote",
  key: `${targetId}:proj`,
  targetId,
  runtimeName: targetId,
  transport: "paired",
  projectId: "proj",
  rootPath: "/repo",
  displayName: "repo",
}) as OpenProjectBinding;

const ASLEEP = bindingOf("target-asleep");
const CONNECTED = bindingOf("target-connected");
const DELETED_MACHINE_ID = `${SAVED_CHATS_MACHINE_PREFIX}key-deleted`;
const TIMEOUT = new Error("Remote ADE service timed out waiting for method agentChat.send");

const waking = (sessionId = "chat-asleep") => useAppStore.getState().cloudWakingSinceBySessionId[sessionId];

/** The woken computer's own row for the chat, with a turn started at `turnStartedAt`. */
function putLiveRow(turnStartedAt: string, lastActivityAt: string): void {
  useAppStore.getState().mergeCrossMachineLanes({
    machineId: "target-new",
    machineName: "New computer",
    targetId: "target-new",
    online: false,
    lanes: [],
    sessions: [{
      id: "chat-asleep",
      laneId: "lane-1",
      toolType: "claude-chat",
      status: "running",
      runtimeState: "running",
      currentTurnStartedAt: turnStartedAt,
      chatIdleSinceAt: null,
      endedAt: null,
      lastActivityAt,
    } as TerminalSessionSummary],
  });
}

beforeEach(async () => {
  useAppStore.setState({ crossMachineLanesByMachineId: {}, cloudWakingSinceBySessionId: {} });
  // A sleeping computer and a connected one keep their connections; the
  // deleted computer has none, so its chats stay as saved copies.
  for (const [binding, online] of [[ASLEEP, false], [CONNECTED, true]] as const) {
    useAppStore.getState().mergeCrossMachineLanes({
      machineId: binding.kind === "remote" ? binding.targetId : "",
      machineName: "Computer",
      targetId: binding.kind === "remote" ? binding.targetId : null,
      projectId: "proj",
      binding,
      online,
      lanes: [],
      sessions: [],
    });
  }
  const row = (machineKey: string, chatId: string) => ({
    machineKey,
    chatId,
    instanceId: null,
    lastSeq: 1,
    updatedAt: 1,
    title: "Chat",
    laneId: "lane-1",
    laneName: "Lane One",
    status: null,
    toolType: "claude-chat",
    provider: null,
    model: null,
    projectKey: "repo-key",
    projectId: "proj",
    projectRoot: "/repo",
    lastActivityAt: null,
  });
  window.ade = {
    cloud: {
      savedChats: {
        list: async () => ({
          nextCursor: null,
          chats: [row("key-asleep", "chat-asleep"), row("key-connected", "chat-connected"), row("key-deleted", "chat-deleted")],
        }),
      },
    },
  } as unknown as typeof window.ade;
  const connection = (targetId: string, machineKey: string, state: string) => ({
    target: { id: targetId, name: targetId, hostname: null, pairedMachine: { machineKey } },
    state,
    projects: [{ projectId: "proj", rootPath: "/repo", displayName: "repo" }],
  });
  // A fresh read of the account's computers, which no longer lists the deleted one.
  noteCloudLaneMachines([]);
  await refreshCloudSavedChats({
    projectKey: "repo-key",
    isActive: () => true,
    connections: [
      connection("target-asleep", "key-asleep", "disconnected"),
      connection("target-connected", "key-connected", "connected"),
    ] as never,
  });
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  if (originalAde === undefined) delete (globalThis.window as { ade?: unknown }).ade;
  else globalThis.window.ade = originalAde;
});

describe("the waking mark of a send that wakes a cloud computer", () => {
  // The submit path settles in its catch, then again in `finally`: the second
  // call must not undo what the first decided.
  it.each<{ name: string; failure: unknown; messageLeft: boolean; keptUntilTimeout: boolean }>([
    { name: "a send that went through ends it", failure: undefined, messageLeft: true, keptUntilTimeout: false },
    { name: "a refusal ends it", failure: new Error("over_plan_disk: Your disk is above the free plan."), messageLeft: true, keptUntilTimeout: false },
    { name: "a timeout before the message left ends it", failure: TIMEOUT, messageLeft: false, keptUntilTimeout: false },
    { name: "a timeout after the message left keeps it until the wake's time is up", failure: TIMEOUT, messageLeft: true, keptUntilTimeout: true },
  ])("$name", ({ failure, messageLeft, keptUntilTimeout }) => {
    const mark = markCloudWakeForSend("chat-asleep", ASLEEP);
    expect(waking()).toEqual(expect.any(String));
    mark!.settle(failure, messageLeft);
    mark!.settle();
    expect(waking() !== undefined).toBe(keptUntilTimeout);
    vi.advanceTimersByTime(WOKEN_MACHINE_CONNECT_WAIT_MS - 1);
    expect(waking() !== undefined).toBe(keptUntilTimeout);
    vi.advanceTimersByTime(1);
    expect(waking()).toBeUndefined();
  });

  it("marks only a sleeping computer, holds through overlapping sends, ends on a new turn only, and never outlives its backstop", async () => {
    // A connected computer wakes nothing; a deleted one can't wake.
    const deletedPin = useAppStore.getState().crossMachineLanesByMachineId[DELETED_MACHINE_ID]?.binding;
    expect(deletedPin).toBeTruthy();
    expect(markCloudWakeForSend("chat-connected", CONNECTED)).toBeNull();
    expect(markCloudWakeForSend("chat-deleted", deletedPin)).toBeNull();

    // Two sends at once: the mark lasts until the last one settles.
    let finishFirst!: () => void;
    let finishSecond!: () => void;
    const first = sendWithCloudWakeMark("chat-asleep", ASLEEP, () => new Promise<void>((resolve) => { finishFirst = resolve; }));
    const second = sendWithCloudWakeMark("chat-asleep", ASLEEP, () => new Promise<void>((resolve) => { finishSecond = resolve; }));
    const since = waking();
    expect(since).toEqual(expect.any(String));
    finishFirst();
    await first;
    expect(waking()).toBe(since);
    finishSecond();
    await second;
    expect(waking()).toBeUndefined();

    // A turn the woken machine showed before the send does not end the mark;
    // a new one does, before the send settles.
    putLiveRow("2026-11-10T10:00:00.000Z", "2026-11-10T10:00:00.000Z");
    const mark = markCloudWakeForSend("chat-asleep", ASLEEP);
    const before = useAppStore.getState().crossMachineLanesByMachineId;
    putLiveRow("2026-11-10T10:00:00.000Z", "2026-11-10T10:01:00.000Z");
    expect(useAppStore.getState().crossMachineLanesByMachineId).not.toBe(before);
    expect(waking()).toEqual(expect.any(String));
    putLiveRow("2026-11-10T10:02:00.000Z", "2026-11-10T10:02:00.000Z");
    expect(waking()).toBeUndefined();
    mark!.settle(TIMEOUT);
    vi.runOnlyPendingTimers();
    expect(waking()).toBeUndefined();

    // A send that never settles still ends its mark, at twice the wake's time.
    markCloudWakeForSend("chat-asleep", ASLEEP);
    vi.advanceTimersByTime(2 * WOKEN_MACHINE_CONNECT_WAIT_MS - 1);
    expect(waking()).toEqual(expect.any(String));
    vi.advanceTimersByTime(1);
    expect(waking()).toBeUndefined();
  });
});

describe("the server's answer for a saved chat's computer", () => {
  const MACHINE_ID = `${SAVED_CHATS_MACHINE_PREFIX}key-told`;
  const told = (chatId: string, updatedAt: number, computer: unknown) => ({
    machineKey: "key-told",
    chatId,
    instanceId: null,
    lastSeq: 1,
    updatedAt,
    title: "Chat",
    laneId: "lane-told",
    laneName: "Lane Told",
    status: null,
    toolType: "claude-chat",
    provider: null,
    model: null,
    projectKey: "repo-key",
    projectId: "proj",
    projectRoot: "/repo",
    lastActivityAt: null,
    computer,
  });
  const DELETED = { state: "deleted", deletedAt: 1, reason: "idle" };
  const EXISTS = { state: "exists" };

  // No connection on this desktop: the server's answer, then the open computer list (or, without either, a
  // fresh lane index) decides. A computer the server says exists stays live, so its rows never jump, and a
  // computer list that lacks it (a short or kept read) never sends its next message to a new computer.
  it.each<[string, unknown[], boolean, boolean, boolean?]>([
    ["a deleted computer is gone, even with no fresh lane index", [told("chat-1", 2, DELETED)], false, true],
    ["a computer that exists is not gone, though a fresh index lists no lane computer for it", [told("chat-1", 2, EXISTS)], true, false],
    ["one row that says it exists outweighs a newer row that says deleted", [told("chat-1", 3, DELETED), told("chat-2", 2, EXISTS)], true, false],
    ["a computer that exists is not gone, though the open computer list lacks it", [told("chat-1", 2, EXISTS)], true, false, true],
    ["a deleted computer the open computer list lacks is gone", [told("chat-1", 2, DELETED)], true, true, true],
    ["with no answer from the server, the open computer list that lacks it decides", [told("chat-1", 2, undefined)], true, true, true],
  ])("%s", async (_label, chats, indexFresh, gone, listOpen = false) => {
    if (!indexFresh) vi.setSystemTime(Date.now() + 11 * 60_000);
    window.ade = {
      cloud: {
        savedChats: { list: async () => ({ nextCursor: null, chats }) },
        listMachines: async () => ({ state: "ok", machines: [], instanceCount: 0, runningCount: 0, account: null, message: null }),
      },
    } as unknown as typeof window.ade;
    // A surface keeps the account's computer list current (`watchedCloudMachines`); it lacks this computer.
    const watching = listOpen ? renderHook(() => useCloudMachines(true)) : null;
    if (watching) await act(async () => {});
    expect(watchedCloudMachines()?.machines ?? null).toEqual(listOpen ? [] : null);

    await refreshCloudSavedChats({ projectKey: "repo-key", isActive: () => true, connections: [] as never });

    const slice = useAppStore.getState().crossMachineLanesByMachineId[MACHINE_ID];
    expect(slice, "the saved chats get a slice").toBeTruthy();
    expect(slice!.computerGone === true).toBe(gone);
    expect(slice!.sessions.map((session) => session.id).sort()).toEqual(chats.map((chat) => (chat as { chatId: string }).chatId).sort());
    watching?.unmount();
  });

  it("lists nowhere a copy no ADE Cloud computer saved, chat or CLI: it moved to the person's own machine with its lane", async () => {
    const cli = {
      machineKey: "key-told", sessionId: "cli-1", instanceId: null, lineCount: 1, bytes: 1, updatedAt: 2,
      title: "CLI", laneId: "lane-1", laneName: "Lane", toolType: "claude-code", projectKey: "repo-key", projectId: null,
      parentChatId: null, status: "exited", lastActivityAt: null,
    };
    window.ade = {
      cloud: { savedChats: { list: async () => ({ nextCursor: null, chats: [told("chat-1", 2, null)] }) } },
      adeCloud: { projectOverview: async () => ({ origin: "repo-key", lanes: [], truncated: false, chats: [], nextChatCursor: null, sessions: [cli], git: [], deletingSoon: [], checkedAt: 2 }) },
    } as unknown as typeof window.ade;

    await refreshCloudSavedChats({ projectKey: "repo-key", isActive: () => true, connections: [] as never });

    expect(useAppStore.getState().crossMachineLanesByMachineId[MACHINE_ID]).toBeUndefined();
  });
});

describe("a lane deleted while a saved chats read is out", () => {
  const MACHINE_ID = `${SAVED_CHATS_MACHINE_PREFIX}key-gone`;
  const chat = (chatId: string, laneId: string) => ({
    machineKey: "key-gone",
    chatId,
    instanceId: null,
    lastSeq: 1,
    updatedAt: 1,
    title: "Chat",
    laneId,
    laneName: laneId,
    status: null,
    toolType: "claude-chat",
    provider: null,
    model: null,
    projectKey: "repo-key",
    projectId: "proj",
    projectRoot: "/repo",
    lastActivityAt: null,
    computer: { state: "deleted", deletedAt: 1, reason: "freed" },
  });
  const BOTH = [chat("chat-deleted-lane", "lane-deleted"), chat("chat-other-lane", "lane-other")];
  const read = () => refreshCloudSavedChats({ projectKey: "repo-key", isActive: () => true, connections: [] as never });
  const listed = () => {
    const slice = useAppStore.getState().crossMachineLanesByMachineId[MACHINE_ID];
    return { lanes: slice?.lanes.map((lane) => lane.id).sort() ?? [], chats: slice?.sessions.map((session) => session.id).sort() ?? [] };
  };

  it("leaves it out of a read that started before the delete, lists what a later read returns, and drops a lane whose chats are gone", async () => {
    let answer: Promise<unknown> = Promise.resolve({ nextCursor: null, chats: BOTH });
    window.ade = { cloud: { savedChats: { list: () => answer } } } as unknown as typeof window.ade;
    await read();
    expect(listed().lanes).toEqual(["lane-deleted", "lane-other"]);

    // A read goes out; the server confirms the delete before its answer lands.
    let land!: (value: unknown) => void;
    answer = new Promise((resolve) => { land = resolve; });
    const early = read();
    noteCloudSavedChatsDeleted({ laneIds: ["lane-deleted"], chatIds: ["chat-deleted-lane"] });
    const slice = useAppStore.getState().crossMachineLanesByMachineId[MACHINE_ID]!;
    useAppStore.getState().mergeCrossMachineLanes({
      ...slice,
      lanes: slice.lanes.filter((lane) => lane.id !== "lane-deleted"),
      sessions: slice.sessions.filter((session) => session.laneId !== "lane-deleted"),
    });
    land({ nextCursor: null, chats: BOTH });
    await early;
    expect(listed(), "the early answer can't bring the lane back").toEqual({ lanes: ["lane-other"], chats: ["chat-other-lane"] });

    // A read that started after the delete is the server's answer: what it returns lists.
    answer = Promise.resolve({ nextCursor: null, chats: BOTH });
    await read();
    expect(listed().lanes).toEqual(["lane-deleted", "lane-other"]);

    // A deleted computer's lane goes once none of its chats is returned.
    answer = Promise.resolve({ nextCursor: null, chats: [BOTH[1]] });
    await read();
    expect(listed()).toEqual({ lanes: ["lane-other"], chats: ["chat-other-lane"] });
  });

  it("ignores orphaned terminal copies of a deleted unkept cloud computer with no saved chats", async () => {
    const orphanMachineId = `${SAVED_CHATS_MACHINE_PREFIX}key-orphan-term`;
    window.ade = {
      cloud: { savedChats: { list: async () => ({ nextCursor: null, chats: [] }) } },
      adeCloud: {
        projectOverview: async () => ({
          origin: "repo-key",
          lanes: [],
          truncated: false,
          chats: [],
          nextChatCursor: null,
          sessions: [{
            machineKey: "key-orphan-term",
            sessionId: "shell-1",
            instanceId: "nmj0hbrr94",
            laneId: "lane-orphan",
            laneName: "Chat Load Error Investigation",
            laneColor: null,
            kind: "shell",
            toolType: "shell",
            title: "App Control",
            status: "exited",
            updatedAt: 2,
            lastActivityAt: 2,
            projectKey: "repo-key",
            format: "text",
          }],
          git: [],
          deletingSoon: [],
          checkedAt: 2,
        }),
      },
    } as unknown as typeof window.ade;
    // Mark lane index fresh with no live computer matching key-orphan-term.
    const { noteCloudLaneMachines } = await import("./adeCloudLaneIndex");
    noteCloudLaneMachines([]);

    await refreshCloudSavedChats({ projectKey: "repo-key", isActive: () => true, connections: [] as never });

    expect(useAppStore.getState().crossMachineLanesByMachineId[orphanMachineId]).toBeUndefined();
  });
});

describe("settling a saved cloud chat with no live computer", () => {
  const sessionOf = (id: string) =>
    Object.values(useAppStore.getState().crossMachineLanesByMachineId)
      .flatMap((slice) => slice.sessions)
      .find((session) => session.id === id);

  it("settles on the account for a resting or deleted computer, keeps a live one on its runtime, and patches only the rows the server changed", async () => {
    const deletedPin = useAppStore.getState().crossMachineLanesByMachineId[DELETED_MACHINE_ID]?.binding;
    const asleepSlice = Object.values(useAppStore.getState().crossMachineLanesByMachineId)
      .find((slice) => slice.sessions.some((session) => session.id === "chat-asleep"));
    expect(asleepSlice, "the resting computer's saved chat is in the store").toBeTruthy();
    expect(deletedPin, "the deleted computer has a saved-chats pin").toBeTruthy();

    // A connected computer settles through its own runtime; a resting or
    // deleted one has none to dial, so its machine key goes to the account.
    expect(savedChatsSettleMachineKey(CONNECTED)).toBeNull();
    expect(savedChatsSettleMachineKey(ASLEEP)).toBe("key-asleep");
    expect(savedChatsSettleMachineKey(deletedPin)).toBe("key-deleted");

    // A second chat on the resting computer: a server answer that leaves it
    // out must not mark it settled locally.
    useAppStore.getState().mergeCrossMachineLanes({
      ...asleepSlice!,
      sessions: [...asleepSlice!.sessions, { ...asleepSlice!.sessions[0]!, id: "chat-kept", title: "Kept" }],
    });
    const settle = vi.fn(async (
      { chatIds, settled }: { chatIds: string[]; settled: boolean },
    ): Promise<{ ok: true; chatIds: string[]; settledAt: string | null }> => ({
      ok: true,
      chatIds: chatIds.filter((id) => id === "chat-asleep"),
      settledAt: settled ? "2026-12-04T08:00:00.000Z" : null,
    }));
    window.ade = { cloud: { savedChats: { settle } } } as unknown as typeof window.ade;

    const changed = await settleSavedCloudChats("key-asleep", ["chat-asleep", "chat-kept"], true);

    expect(settle).toHaveBeenCalledWith({ machineKey: "key-asleep", chatIds: ["chat-asleep", "chat-kept"], settled: true });
    expect(changed).toEqual(["chat-asleep"]);
    expect(sessionOf("chat-asleep")?.settledAt).toBe("2026-12-04T08:00:00.000Z");
    expect(sessionOf("chat-kept")?.settledAt).toBeUndefined();

    // Unsettle is the way out: the timestamp goes and an optimistic settled
    // override on the row goes with it, so it leaves the Settled shelf now.
    const settledSlice = Object.values(useAppStore.getState().crossMachineLanesByMachineId)
      .find((slice) => slice.sessions.some((session) => session.id === "chat-asleep"))!;
    useAppStore.getState().mergeCrossMachineLanes({
      ...settledSlice,
      sessions: settledSlice.sessions.map((session) => (
        session.id === "chat-asleep" ? { ...session, settleOverride: "settled" as const } : session
      )),
    });
    settle.mockImplementationOnce(async ({ chatIds }) => ({ ok: true as const, chatIds, settledAt: null }));
    await settleSavedCloudChats("key-asleep", ["chat-asleep"], false);
    expect(sessionOf("chat-asleep")?.settledAt).toBeNull();
    expect(sessionOf("chat-asleep")?.settleOverride ?? null).toBeNull();

    // A chat whose lane moved is listed under the new computer but its copy
    // stays at the old key until the move saves: the settle must name that copy.
    replaceSavedChatLocations([{
      pinKey: ASLEEP.key,
      location: {
        machineKey: "key-asleep",
        readMachineKey: "key-old",
        chatId: "chat-moved",
        machineId: "target-asleep",
        computerGone: false,
        row: {} as never,
      },
    }]);
    settle.mockClear();
    await settleSavedCloudChats("key-asleep", ["chat-moved"], true, ASLEEP);
    expect(settle).toHaveBeenCalledWith({ machineKey: "key-old", chatIds: ["chat-moved"], settled: true });
  });

  it("keeps the ids the account already changed when a later batch fails", async () => {
    // One machine's group is bigger than the server's 200-id cap: the first
    // batch lands, the second fails. The first batch stays settled so its
    // rows keep their Undo; the rest is reported.
    const ids = Array.from({ length: 250 }, (_, index) => `chat-batch-${index}`);
    const settle = vi.fn(async (
      { chatIds, settled }: { chatIds: string[]; settled: boolean },
    ): Promise<{ ok: true; chatIds: string[]; settledAt: string | null }> => {
      if (chatIds.includes("chat-batch-200")) throw new Error("network");
      return { ok: true, chatIds, settledAt: settled ? "2026-12-04T09:00:00.000Z" : null };
    });
    window.ade = { cloud: { savedChats: { settle } } } as unknown as typeof window.ade;

    const outcome = await settleSavedCloudChats("key-asleep", ids, true)
      .then(() => null, (error: unknown) => error);
    expect(outcome).toBeInstanceOf(PartialSavedChatsSettleError);
    expect((outcome as PartialSavedChatsSettleError).changed).toEqual(ids.slice(0, 200));
    expect((outcome as PartialSavedChatsSettleError).failed).toEqual(ids.slice(200));
    expect(settle).toHaveBeenCalledTimes(2);
  });
});
