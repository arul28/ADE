import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createCloudLaneLaunchService, type CloudLaneLaunchDeps, type CloudLaneLaunchService } from "./cloudLaneLaunchService";
import { CANCEL_PIPELINE_WAIT_MS, COMPUTER_DELETED_SENTENCE } from "./cloudLaneLaunchSteps";
import { CloudProviderError } from "./cloudProvider";
import HANDED_OFF_RECORD from "./__fixtures__/handedOffCloudLaunch.json";
import { encodeRoutePresetId } from "../../../shared/harnessRoutes";
import { CLOUD_COMPUTER_KEPT_CODE, CLOUD_LAUNCH_CANCELLED_COMPUTER_KEPT } from "../../../../../account-directory/src/cloud/contract";

const LAUNCH_ID = HANDED_OFF_RECORD.snapshot.launchId;
const INSTANCE_ID = HANDED_OFF_RECORD.snapshot.cloud.instanceId;
const quiet = { info: () => undefined, warn: () => undefined, error: () => undefined, debug: () => undefined };

const services: CloudLaneLaunchService[] = [];
afterEach(() => {
  for (const service of services.splice(0)) service.dispose();
});

/**
 * A launch already handed to its computer's brain, mid-setup (a real record:
 * the environment stage was running when that computer was deleted), with the
 * brain unreachable from here and ADE Cloud's list as given.
 */
function handedOffLaunch(
  listInstances: () => Promise<Array<{ id: string; status: string }>>,
  getLaunch: () => Promise<unknown>,
  getInstance: () => Promise<{ id: string; status: string }> = notFound,
) {
  const recordsDir = fs.mkdtempSync(path.join(os.tmpdir(), "cloud-lane-launch-"));
  fs.writeFileSync(path.join(recordsDir, `${LAUNCH_ID}.json`), JSON.stringify(HANDED_OFF_RECORD));
  const callChatAction = vi.fn(async (_binding: unknown, action: string) => {
    if (action === "getLaunch") return await getLaunch();
    throw new Error(`the computer is gone (${action})`);
  });
  const service = createCloudLaneLaunchService({
    recordsDir,
    logger: quiet,
    emit: () => undefined,
    creator: { client: async () => ({ listInstances, getInstance }), directoryBaseUrl: () => null },
    removeAccountMachine: async () => undefined,
    pairMachine: async (machineKey: string) => ({ targetId: machineKey }),
    connect: async () => true,
    listProjects: async () => [],
    resolveBinding: async () => HANDED_OFF_RECORD.snapshot.cloud.binding,
    callChatAction,
    subscribeChatLaunchEvents: async () => () => undefined,
    // Nothing resumes on its own here: each read below is the test's.
    resumeDelayMs: 60 * 60_000,
  } as unknown as CloudLaneLaunchDeps);
  services.push(service);
  return { service, callChatAction };
}

const unreachable = async () => {
  throw new Error("connect ECONNREFUSED");
};

/** The computer's own read (`GET /cloud/instances/<id>`) of a computer gone from the account. */
async function notFound(): Promise<never> {
  throw new CloudProviderError("That computer isn't on this account.", "not_found", 404);
}

describe("a cloud lane launch whose computer is gone", () => {
  it.each([
    ["ADE Cloud no longer lists the computer and its own read finds none", async () => [], notFound, "failed"],
    ["ADE Cloud lists it deleted", async () => [{ id: INSTANCE_ID, status: "deleted" }], async () => ({ id: INSTANCE_ID, status: "deleted" }), "failed"],
    // Unreachable but still there (restarting, a network blip): it keeps going.
    ["ADE Cloud still lists it", async () => [{ id: INSTANCE_ID, status: "running" }], notFound, "running"],
    // One list proves nothing alone (a kept or partial answer): the computer's own read finds it.
    ["ADE Cloud's list leaves it out but its own read finds it", async () => [], async () => ({ id: INSTANCE_ID, status: "stopped" }), "running"],
    ["ADE Cloud's list leaves it out and its own read fails", async () => [], unreachable, "running"],
    // A list that fails (the account lost ADE Cloud, the service is down) proves nothing.
    ["ADE Cloud's list fails", async () => { throw new Error("404 not_found"); }, notFound, "running"],
  ] as const)("%s", async (_label, listInstances, getInstance, phase) => {
    const { service } = handedOffLaunch(listInstances, unreachable, getInstance as () => Promise<{ id: string; status: string }>);

    const snapshot = await service.get({ launchId: LAUNCH_ID });

    expect(snapshot?.phase).toBe(phase);
    expect(snapshot?.error ?? null).toBe(phase === "failed" ? COMPUTER_DELETED_SENTENCE : null);
  });

  it("stays ended when a read already out comes back, and Delete closes it without the computer", async () => {
    let answerLateRead: (value: unknown) => void = () => undefined;
    const lateRead = new Promise((resolve) => { answerLateRead = resolve; });
    let reads = 0;
    const { service, callChatAction } = handedOffLaunch(async () => [], async () => (++reads === 1 ? await lateRead : await unreachable()));

    const first = service.get({ launchId: LAUNCH_ID });
    expect((await service.get({ launchId: LAUNCH_ID }))?.phase).toBe("failed");
    // The read that was out before the computer was found gone says "running".
    answerLateRead({ ...HANDED_OFF_RECORD.snapshot, sequence: HANDED_OFF_RECORD.snapshot.sequence + 10_000 });
    await first;
    expect((await service.get({ launchId: LAUNCH_ID }))?.phase).toBe("failed");

    await expect(service.retry({ launchId: LAUNCH_ID })).rejects.toThrow(COMPUTER_DELETED_SENTENCE);
    const cancelled = await service.cancel({ launchId: LAUNCH_ID });
    expect(cancelled?.phase).toBe("cancelled");
    expect(callChatAction.mock.calls.map(([, action]) => action)).not.toContain("cancelLaunch");
  });
});

describe("a cloud lane launch whose computer still clones", () => {
  // `kept`: someone used the computer and the person never chose to delete that work, so the server kept it,
  // and nothing here may delete it either. `deleteComputer`: the person's yes after that warning.
  it.each<[string, { deleteComputer: boolean; kept: boolean }]>([
    ["a cancel deletes the computer after the pairing lands", { deleteComputer: false, kept: false }],
    ["a cancel the server answers with a kept computer deletes nothing here", { deleteComputer: false, kept: true }],
    ["a cancel with the person's confirm asks the server to delete a used computer, and it goes", { deleteComputer: true, kept: false }],
  ])("pairs during the clone, finds the project only after it, and %s", async (_label, { deleteComputer, kept }) => {
    const recordsDir = fs.mkdtempSync(path.join(os.tmpdir(), "cloud-lane-launch-"));
    // The same launch before its hand-off: in the account, its machine key read, still cloning.
    const stages = HANDED_OFF_RECORD.snapshot.stages.map((stage) => ({
      ...stage,
      ...(["computer", "join"].includes(stage.id)
        ? { startedAt: "2026-11-16T01:08:00.000Z" }
        : { status: stage.id === "clone" ? "running" : "pending", startedAt: null, endedAt: null, detail: null }),
    }));
    fs.writeFileSync(path.join(recordsDir, `${LAUNCH_ID}.json`), JSON.stringify({
      ...HANDED_OFF_RECORD,
      targetId: null,
      sequenceBase: 0,
      snapshot: { ...HANDED_OFF_RECORD.snapshot, stages, cloud: { ...HANDED_OFF_RECORD.snapshot.cloud, binding: null, handedOff: false } },
    }));
    const server = {
      launchId: LAUNCH_ID, state: "joined", kind: "chat", sizeId: "medium", projectOrigin: "github.com/arul28/ade", laneId: null, laneName: null,
      instanceId: INSTANCE_ID, request: null, approval: null, sessionId: null, error: null, createdAt: 1, updatedAt: 1, expiresAt: 0,
      stages: [{ id: "computer", status: "done" }, { id: "join", status: "done" }, { id: "clone", status: "running", detail: "arul28/ade" }],
    };
    let statusReads = 0;
    let afterReads: { count: number; resolve: () => void } | null = null;
    const cancelUrls: string[] = [];
    const fetch = vi.fn(async (url: string, init: { method: string }) => {
      if (init.method === "GET" && afterReads && ++statusReads >= afterReads.count) afterReads.resolve();
      if (init.method === "DELETE") cancelUrls.push(String(url));
      const cancelled = { ...server, state: "cancelled", ...(kept ? { keptComputerId: INSTANCE_ID, error: CLOUD_LAUNCH_CANCELLED_COMPUTER_KEPT } : {}) };
      return new Response(JSON.stringify(init.method === "DELETE" ? cancelled : server), { status: 200 });
    });
    const order: string[] = [];
    let release: () => void = () => undefined;
    let pairCalled: () => void = () => undefined;
    const pairing = new Promise<void>((resolve) => { pairCalled = resolve; });
    let deleted = false;
    const instance = () => ({ id: INSTANCE_ID, status: deleted ? "deleted" : "running", metadata: { ade_request_id: LAUNCH_ID } });
    const deps = {
      recordsDir,
      logger: quiet,
      // The pairing lands only a while after the cancel aborted the run, later than a cleanup that didn't wait for it.
      emit: (event: { type: string; launch?: { phase: string } }) => {
        if (event.launch?.phase === "cancelled") setTimeout(release, 50);
      },
      creator: {
        client: async () => ({
          getInstance: async () => instance(),
          listInstances: async () => [instance()],
          deleteInstance: async () => { deleted = true; },
        }),
        directoryBaseUrl: () => "https://account.test",
        getAccountToken: async () => "token",
        fetch,
      },
      removeAccountMachine: async () => undefined,
      forgetMachineConnections: vi.fn(() => { order.push("forgot"); }),
      pairMachine: vi.fn(async (machineKey: string) => {
        pairCalled();
        await new Promise<void>((resolve) => { release = resolve; });
        order.push("paired");
        return { targetId: machineKey };
      }),
      connect: async () => true,
      listProjects: vi.fn(async () => []),
      resolveBinding: vi.fn(),
      callChatAction: vi.fn(),
      subscribeChatLaunchEvents: async () => () => undefined,
      // Polls and retries go at once; a cancel waits for the run as long as it takes.
      sleep: (ms: number) => new Promise<void>((resolve) => { if (ms !== CANCEL_PIPELINE_WAIT_MS) setTimeout(resolve, 1); }),
      resumeDelayMs: 0,
    };
    const service = createCloudLaneLaunchService(deps as unknown as CloudLaneLaunchDeps);
    services.push(service);

    await pairing;
    // Several more reads of the server while the clone runs: its project is not looked for yet.
    await new Promise<void>((resolve) => { afterReads = { count: statusReads + 3, resolve }; });
    expect(deps.listProjects).not.toHaveBeenCalled();

    const cancelled = await service.cancel({ launchId: LAUNCH_ID, ...(deleteComputer ? { deleteComputer: true } : {}) });

    expect(cancelled?.phase).toBe("cancelled");
    expect(cancelUrls.map((url) => new URL(url).searchParams.get("deleteComputer"))).toEqual([deleteComputer ? "1" : null]);
    expect(deleted).toBe(!kept);
    if (kept) {
      // Still on the account and in the machine lists, and the cancel's note says so.
      expect(deps.forgetMachineConnections).not.toHaveBeenCalled();
      expect(cancelled?.cloud?.endNote).toContain(CLOUD_LAUNCH_CANCELLED_COMPUTER_KEPT);
    } else {
      expect(order).toEqual(["paired", "forgot"]);
    }
    expect(deps.listProjects).not.toHaveBeenCalled();
  });
});

describe("a cloud lane launch cancelled on another device", () => {
  // `kept`: someone used the computer and that cancel (the web, the phone) had no confirm, so the server kept it.
  it.each<[string, { kept: boolean }]>([
    ["deletes the computer it made", { kept: false }],
    ["keeps a computer the server kept, and its note says so", { kept: true }],
  ])("ends as a cancel with the server's end note, sends no cancel of its own, and %s", async (_label, { kept }) => {
    const recordsDir = fs.mkdtempSync(path.join(os.tmpdir(), "cloud-lane-launch-"));
    const stages = HANDED_OFF_RECORD.snapshot.stages.map((stage) => ({
      ...stage,
      ...(["computer", "join"].includes(stage.id)
        ? { startedAt: "2026-11-16T01:08:00.000Z" }
        : { status: stage.id === "clone" ? "running" : "pending", startedAt: null, endedAt: null, detail: null }),
    }));
    fs.writeFileSync(path.join(recordsDir, `${LAUNCH_ID}.json`), JSON.stringify({
      ...HANDED_OFF_RECORD,
      targetId: null,
      sequenceBase: 0,
      snapshot: { ...HANDED_OFF_RECORD.snapshot, stages, cloud: { ...HANDED_OFF_RECORD.snapshot.cloud, binding: null, handedOff: false } },
    }));
    const server = {
      launchId: LAUNCH_ID, state: "joined", kind: "chat", sizeId: "medium", projectOrigin: "github.com/arul28/ade", laneId: null, laneName: null,
      instanceId: INSTANCE_ID, request: null, approval: null, sessionId: null, error: null, endNote: null as string | null, createdAt: 1, updatedAt: 1, expiresAt: 0,
      stages: [{ id: "computer", status: "done" }, { id: "join", status: "done" }, { id: "clone", status: "running", detail: "arul28/ade" }],
    };
    let reads = 0;
    const fetch = vi.fn(async (_url: string, init: { method: string }) => {
      // The phone cancels after a few reads: the server answers the cancel from then on.
      if (init.method === "GET" && ++reads === 3) {
        Object.assign(server, kept
          ? { state: "cancelled", endNote: "This wait used credits.", error: CLOUD_LAUNCH_CANCELLED_COMPUTER_KEPT, keptComputerId: INSTANCE_ID }
          : { state: "cancelled", endNote: "Nothing was charged for the wait." });
      }
      return new Response(JSON.stringify(server), { status: 200 });
    });
    let ended: (phase: string) => void = () => undefined;
    const end = new Promise<string>((resolve) => { ended = resolve; });
    let deleted = false;
    const instance = () => ({ id: INSTANCE_ID, status: deleted ? "deleted" : "running", metadata: { ade_request_id: LAUNCH_ID } });
    let cleaned: () => void = () => undefined;
    const cleanup = new Promise<void>((resolve) => { cleaned = resolve; });
    const service = createCloudLaneLaunchService({
      recordsDir,
      logger: {
        ...quiet,
        info: (event: string) => {
          if (event === "cloud_lane_launch.cancelled_computer_kept" || event === "cloud_lane_launch.computer_deleted") cleaned();
        },
      },
      emit: (event: { launch?: { phase: string } }) => {
        if (event.launch?.phase === "cancelled" || event.launch?.phase === "failed") ended(event.launch.phase);
      },
      creator: {
        client: async () => ({ getInstance: async () => instance(), listInstances: async () => [instance()], deleteInstance: async () => { deleted = true; } }),
        directoryBaseUrl: () => "https://account.test",
        getAccountToken: async () => "token",
        fetch,
      },
      removeAccountMachine: async () => undefined,
      forgetMachineConnections: () => undefined,
      pairMachine: async (machineKey: string) => ({ targetId: machineKey }),
      connect: async () => true,
      listProjects: async () => [],
      resolveBinding: vi.fn(),
      callChatAction: vi.fn(),
      subscribeChatLaunchEvents: async () => () => undefined,
      sleep: () => new Promise<void>((resolve) => { setTimeout(resolve, 1); }),
      resumeDelayMs: 0,
    } as unknown as CloudLaneLaunchDeps);
    services.push(service);

    expect(await end).toBe("cancelled");
    await cleanup;
    const snapshot = await service.get({ launchId: LAUNCH_ID });
    expect(snapshot).toMatchObject({
      phase: "cancelled",
      error: null,
      cloud: { endNote: kept ? `This wait used credits. ${CLOUD_LAUNCH_CANCELLED_COMPUTER_KEPT}` : "Nothing was charged for the wait." },
    });
    expect(deleted).toBe(!kept);
    expect(fetch.mock.calls.filter(([url, init]) => init.method === "DELETE" && String(url).includes(LAUNCH_ID))).toEqual([]);
  });
});

describe("a handed-off cloud lane launch cancelled here", () => {
  // This app last read the computer as unused; the server's cancel reads its use at that moment.
  it.each<[string, { kept: boolean }]>([
    ["deletes the computer when the server kept nothing", { kept: false }],
    ["keeps a computer someone used since this app's last read, as the server says", { kept: true }],
  ])("asks the server after the brain, and %s", async (_label, { kept }) => {
    const recordsDir = fs.mkdtempSync(path.join(os.tmpdir(), "cloud-lane-launch-"));
    fs.writeFileSync(path.join(recordsDir, `${LAUNCH_ID}.json`), JSON.stringify({
      ...HANDED_OFF_RECORD,
      snapshot: { ...HANDED_OFF_RECORD.snapshot, cloud: { ...HANDED_OFF_RECORD.snapshot.cloud, computerInUse: false } },
    }));
    const server = {
      launchId: LAUNCH_ID, state: "cancelled", kind: "chat", sizeId: "medium", projectOrigin: "github.com/arul28/ade", laneId: null, laneName: null,
      instanceId: INSTANCE_ID, request: null, approval: null, sessionId: null, createdAt: 1, updatedAt: 1, expiresAt: 0, stages: [],
      ...(kept ? { error: CLOUD_LAUNCH_CANCELLED_COMPUTER_KEPT, keptComputerId: INSTANCE_ID } : { error: null }),
    };
    const fetch = vi.fn(async (_url: string, _init: { method: string }) => new Response(JSON.stringify(server), { status: 200 }));
    let deleted = false;
    const instance = () => ({ id: INSTANCE_ID, status: deleted ? "deleted" : "running", metadata: { ade_request_id: LAUNCH_ID } });
    const callChatAction = vi.fn(async (_binding: unknown, action: string) => {
      if (action === "cancelLaunch") return { ...HANDED_OFF_RECORD.snapshot, phase: "cancelled" };
      throw new Error(`not here (${action})`);
    });
    const service = createCloudLaneLaunchService({
      recordsDir,
      logger: quiet,
      emit: () => undefined,
      creator: {
        client: async () => ({ getInstance: async () => instance(), listInstances: async () => [instance()], deleteInstance: async () => { deleted = true; } }),
        directoryBaseUrl: () => "https://account.test",
        getAccountToken: async () => "token",
        fetch,
      },
      removeAccountMachine: async () => undefined,
      forgetMachineConnections: () => undefined,
      pairMachine: async (machineKey: string) => ({ targetId: machineKey }),
      connect: async () => true,
      listProjects: async () => [],
      resolveBinding: async () => HANDED_OFF_RECORD.snapshot.cloud.binding,
      callChatAction,
      subscribeChatLaunchEvents: async () => () => undefined,
      sleep: () => new Promise<void>((resolve) => { setTimeout(resolve, 1); }),
      // Nothing resumes on its own here: the cancel below is the test's.
      resumeDelayMs: 60 * 60_000,
    } as unknown as CloudLaneLaunchDeps);
    services.push(service);

    const cancelled = await service.cancel({ launchId: LAUNCH_ID });

    expect(cancelled?.phase).toBe("cancelled");
    expect(fetch.mock.calls.filter(([url, init]) => init.method === "DELETE" && url.includes(LAUNCH_ID))).toHaveLength(1);
    expect(deleted).toBe(!kept);
    if (kept) expect(cancelled?.cloud?.endNote).toContain(CLOUD_LAUNCH_CANCELLED_COMPUTER_KEPT);
  });
});

describe("a cancel whose cleanup a quit left, when DAEX opens again", () => {
  // The cancel's server answer, read again now; then, when that says nothing of a keep, the computer's own delete.
  it.each<[string, { answer: "kept" | "cancelled" | "unavailable"; refusesDelete: boolean; deletes: boolean }]>([
    ["deletes the computer when the server kept nothing", { answer: "cancelled", refusesDelete: false, deletes: true }],
    ["keeps a computer the server kept meanwhile", { answer: "kept", refusesDelete: false, deletes: false }],
    ["keeps a computer whose delete the server refuses as kept, when its cancel answer can't be read", { answer: "unavailable", refusesDelete: true, deletes: false }],
  ])("%s", async (_label, { answer, refusesDelete, deletes }) => {
    const recordsDir = fs.mkdtempSync(path.join(os.tmpdir(), "cloud-lane-launch-"));
    fs.writeFileSync(path.join(recordsDir, `${LAUNCH_ID}.json`), JSON.stringify({
      ...HANDED_OFF_RECORD,
      targetId: null,
      cleanupDone: false,
      snapshot: {
        ...HANDED_OFF_RECORD.snapshot,
        phase: "cancelled",
        cloud: { ...HANDED_OFF_RECORD.snapshot.cloud, binding: null, handedOff: false },
      },
    }));
    const server = {
      launchId: LAUNCH_ID, state: "cancelled", kind: "chat", sizeId: "medium", projectOrigin: "github.com/arul28/ade", laneId: null, laneName: null,
      instanceId: INSTANCE_ID, request: null, approval: null, sessionId: null, createdAt: 1, updatedAt: 1, expiresAt: 0, stages: [],
      ...(answer === "kept" ? { error: CLOUD_LAUNCH_CANCELLED_COMPUTER_KEPT, keptComputerId: INSTANCE_ID } : { error: null }),
    };
    const fetch = vi.fn(async () => answer === "unavailable"
      ? new Response(JSON.stringify({ error: { code: "unavailable", message: "Try again." } }), { status: 503 })
      : new Response(JSON.stringify(server), { status: 200 }));
    let deleted = false;
    const instance = () => ({ id: INSTANCE_ID, status: deleted ? "deleted" : "running", metadata: { ade_request_id: LAUNCH_ID } });
    let settled: (event: string) => void = () => undefined;
    const outcome = new Promise<string>((resolve) => { settled = resolve; });
    const service = createCloudLaneLaunchService({
      recordsDir,
      logger: {
        ...quiet,
        info: (event: string) => {
          if (event === "cloud_lane_launch.cancelled_computer_kept" || event === "cloud_lane_launch.computer_deleted") settled(event);
        },
        warn: (event: string) => {
          if (event === "cloud_lane_launch.cleanup_failed") settled(event);
        },
      },
      emit: () => undefined,
      creator: {
        client: async () => ({
          getInstance: async () => instance(),
          listInstances: async () => [instance()],
          deleteInstance: async () => {
            if (refusesDelete) throw new CloudProviderError(CLOUD_LAUNCH_CANCELLED_COMPUTER_KEPT, CLOUD_COMPUTER_KEPT_CODE, 409);
            deleted = true;
          },
        }),
        directoryBaseUrl: () => "https://account.test",
        getAccountToken: async () => "token",
        fetch,
      },
      removeAccountMachine: async () => undefined,
      forgetMachineConnections: () => undefined,
      pairMachine: async (machineKey: string) => ({ targetId: machineKey }),
      connect: async () => true,
      listProjects: async () => [],
      resolveBinding: vi.fn(),
      callChatAction: vi.fn(),
      subscribeChatLaunchEvents: async () => () => undefined,
      sleep: () => new Promise<void>((resolve) => { setTimeout(resolve, 1); }),
      resumeDelayMs: 0,
    } as unknown as CloudLaneLaunchDeps);
    services.push(service);

    expect(await outcome).toBe(deletes ? "cloud_lane_launch.computer_deleted" : "cloud_lane_launch.cancelled_computer_kept");
    expect(deleted).toBe(deletes);
    const snapshot = await service.get({ launchId: LAUNCH_ID });
    expect(snapshot?.error ?? null).toBeNull();
    if (!deletes) expect(snapshot?.cloud?.endNote).toContain(CLOUD_LAUNCH_CANCELLED_COMPUTER_KEPT);
  });
});

describe("a cloud chat launch's model", () => {
  /** Starts a chat launch with these create fields and returns the model its saved record carries to the server and the computer. */
  async function savedModel(create: Record<string, unknown>) {
    const recordsDir = fs.mkdtempSync(path.join(os.tmpdir(), "cloud-lane-launch-"));
    const service = createCloudLaneLaunchService({
      recordsDir,
      logger: quiet,
      emit: () => undefined,
      // No account service: the pipeline stops at its first step, after the record is saved.
      creator: { client: async () => null, directoryBaseUrl: () => null, getAccountToken: async () => null },
      removeAccountMachine: async () => undefined,
      resumeDelayMs: 60 * 60_000,
    } as unknown as CloudLaneLaunchDeps);
    services.push(service);
    const launchId = "22222222-3333-4444-8555-666666666666";
    await service.start({
      originUrl: "https://github.com/arul28/ADE.git",
      args: {
        launchId,
        kind: "chat",
        mode: "background",
        prompt: "Reply with only: ok",
        cloud: { sizeId: "small" },
        chat: { create: { provider: "codex", surface: "work", ...create }, message: { text: "Reply with only: ok" } },
      },
    } as never);
    const saved = JSON.parse(fs.readFileSync(path.join(recordsDir, `${launchId}.json`), "utf8"));
    const chatCreate = saved.launch.chat.create;
    return { model: chatCreate.model ?? null, modelId: chatCreate.modelId ?? null };
  }

  it.each([
    ["no model", { model: "" }],
    ["a blank model", { model: "  ", modelId: " " }],
    // A Custom provider (or route) says where the model runs; the launch still names the model.
    ["a preset with no model", {
      model: "",
      presetId: encodeRoutePresetId({ harness: "codex", source: { kind: "subscription", provider: "codex" }, model: "openai/gpt-6-luna" }),
    }],
  ])("refuses %s: ADE never picks one", async (_label, create) => {
    await expect(savedModel(create)).rejects.toThrow(/Send model/);
  });

  it.each([
    ["a model", { model: "gpt-6-luna" }, { model: "gpt-6-luna", modelId: null }],
    ["a model id", { model: "", modelId: "openai/gpt-6-luna" }, { model: "", modelId: "openai/gpt-6-luna" }],
  ])("keeps %s as given", async (_label, create, expected) => {
    expect(await savedModel(create)).toEqual(expected);
  });
});
