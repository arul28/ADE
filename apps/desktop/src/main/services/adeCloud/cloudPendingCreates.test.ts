import { describe, expect, it } from "vitest";
import type { SyncCredentialStore } from "../../../../../ade-cli/src/services/credentials/credentialStore";
import { createCloudServerProvider } from "./cloudServerProvider";
import { CloudProviderError } from "./cloudProvider";

const createProvider = ({ fetch }: { fetch: (url: string, init?: RequestInit) => Promise<Response> }) =>
  createCloudServerProvider({ accessToken: async () => "account-token", baseUrl: () => "https://directory.invalid", account: "https://directory.invalid|account", fetch });
import { createCloudMachine, type CloudMachineCreatorDeps } from "./cloudMachineCreator";
import { createCloudMachines } from "./cloudMachines";
import {
  createCloudPendingCreateStore,
  readCloudBoxSignedIn,
  reconcileCloudPendingCreate,
} from "./cloudPendingCreates";

/**
 * Half-made cloud boxes bill by the minute, and a box that signed in is
 * someone's real machine. These pin the two ways that goes wrong: a box left
 * billing, and a real machine deleted. Only the provider's HTTP API (fetch) and
 * the credential file are stand-ins.
 */

type FakeBox = {
  id: string;
  status: string;
  metadata: Record<string, string>;
  /** What `ade auth status --json` answers on the box; "unreachable" is the provider's transport error. */
  auth: { exitCode: number; stdout: string } | "unreachable";
  /** the provider accepts the delete but the box never goes. */
  deleteNeverLands?: boolean;
};

function fakeCloud(initial: FakeBox[], options: { createLosesAnswer?: (body: Record<string, unknown>) => FakeBox } = {}) {
  const boxes = new Map(initial.map((box) => [box.id, { ...box }]));
  const calls: string[] = [];
  const json = (status: number, body: unknown) =>
    new Response(body == null ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const wire = (box: FakeBox) => ({ id: box.id, status: box.status, metadata: box.metadata });
  const fetch = async (url: string, init?: RequestInit): Promise<Response> => {
    const method = init?.method ?? "GET";
    const route = url.slice("https://directory.invalid/cloud".length);
    calls.push(`${method} ${route}`);
    const exec = /^\/instances\/([^/]+)\/exec$/.exec(route);
    if (exec) {
      const box = boxes.get(decodeURIComponent(exec[1]!));
      if (!box || box.auth === "unreachable") return json(502, { error: { code: "container_unreachable", message: "unreachable" } });
      return json(200, { exitCode: box.auth.exitCode, stdout: box.auth.stdout, stderr: "" });
    }
    if (route === "/instances" && method === "GET") return json(200, { data: [...boxes.values()].map(wire) });
    if (route === "/instances" && method === "POST") {
      const made = options.createLosesAnswer?.(JSON.parse(String(init?.body)) as Record<string, unknown>);
      if (made) {
        boxes.set(made.id, made);
        throw new TypeError("fetch failed");
      }
      return json(500, { error: { code: "internal_error", message: "not in this fixture" } });
    }
    if (route.startsWith("/templates/")) return json(200, { exists: true });
    const one = /^\/instances\/([^/]+)$/.exec(route);
    if (one) {
      const box = boxes.get(decodeURIComponent(one[1]!));
      if (!box) return json(404, { error: { code: "not_found", message: "gone" } });
      if (method === "DELETE") {
        if (!box.deleteNeverLands) boxes.delete(box.id);
        return new Response(null, { status: 204 });
      }
      return json(200, wire(box));
    }
    return json(500, { error: { code: "internal_error", message: `no route ${method} ${route}` } });
  };
  return { fetch, calls, boxes };
}

/** The shared credential file, in memory. `failWrites` / a raw value it can't parse stand for a broken disk. */
function memoryCredentialFile(raw: Record<string, string> = {}, options: { failWrites?: boolean } = {}) {
  const values = new Map(Object.entries(raw));
  const store = {
    getSync: (key: string) => values.get(key) ?? null,
    setSync: (key: string, value: string) => {
      if (options.failWrites) throw new Error("EACCES: permission denied");
      values.set(key, value);
    },
    deleteSync: (key: string) => {
      if (options.failWrites) throw new Error("EACCES: permission denied");
      values.delete(key);
    },
  } as unknown as SyncCredentialStore;
  return { store, values };
}

const quiet = { info: () => undefined, warn: () => undefined };
const noWait = async () => undefined;

function creatorDeps(fake: ReturnType<typeof fakeCloud>, pendingCreates: CloudMachineCreatorDeps["pendingCreates"]): CloudMachineCreatorDeps {
  return {
    client: async () => createProvider({ fetch: fake.fetch }),
    getAccountToken: async () => "account-token",
    directoryBaseUrl: () => "https://directory.invalid",
    listAccountMachines: async () => { throw new Error("not reached in this fixture"); },
    renameMachine: async () => undefined,
    approveInWindow: async () => { throw new Error("not reached in this fixture"); },
    sleep: noWait,
    logger: quiet,
    pendingCreates,
  };
}

describe("ADE Cloud half-made boxes", () => {
  it.each([
    { box: "answers signed out", auth: { exitCode: 0, stdout: "{\"signedIn\":false}" }, outcome: "deleted", boxRemains: false, recordRemains: false },
    { box: "has no ADE to ask (127)", auth: { exitCode: 127, stdout: "" }, outcome: "deleted", boxRemains: false, recordRemains: false },
    { box: "answers signed in", auth: { exitCode: 0, stdout: "{\"signedIn\":true}" }, outcome: "kept", boxRemains: true, recordRemains: false },
    { box: "is unreachable", auth: "unreachable" as const, outcome: "unresolved", boxRemains: true, recordRemains: true },
    { box: "times out answering", auth: { exitCode: 124, stdout: "" }, outcome: "unresolved", boxRemains: true, recordRemains: true },
    { box: "answers something unreadable", auth: { exitCode: 0, stdout: "starting…" }, outcome: "unresolved", boxRemains: true, recordRemains: true },
    { box: "answers signed out but its delete never lands", auth: { exitCode: 0, stdout: "{\"signedIn\":false}" }, deleteNeverLands: true, outcome: "unresolved", boxRemains: true, recordRemains: true },
  ])("the startup sweep finds a lost create by its request id; a box that $box is $outcome", async ({ auth, deleteNeverLands, outcome, boxRemains, recordRemains }) => {
    const fake = fakeCloud([
      { id: "box-ours", status: "running", metadata: { created_by: "ade", ade_request_id: "req-1" }, auth, deleteNeverLands },
      // Someone else's box (another computer's create, or not ADE's at all).
      { id: "box-theirs", status: "running", metadata: { created_by: "ade", ade_request_id: "req-other" }, auth: { exitCode: 0, stdout: "{\"signedIn\":false}" } },
    ]);
    const file = memoryCredentialFile();
    const store = createCloudPendingCreateStore(() => file.store, quiet);
    // Recorded before the create went out; the quit lost the box's id.
    store.begin("req-1", Date.now());
    const client = createProvider({ fetch: fake.fetch });

    const result = await reconcileCloudPendingCreate(client, store.list()[0]!, {
      store,
      logger: quiet,
      sleep: noWait,
      isSignedIn: (instanceId) => readCloudBoxSignedIn(client, instanceId, quiet),
    });

    expect(result[outcome as "deleted" | "kept" | "unresolved"]).toEqual(["box-ours"]);
    expect(fake.boxes.has("box-ours")).toBe(boxRemains);
    expect(store.list().map((record) => record.requestId)).toEqual(recordRemains ? ["req-1"] : []);
    expect(fake.boxes.has("box-theirs")).toBe(true);
    expect(fake.calls.filter((call) => call === "DELETE /instances/box-theirs")).toEqual([]);
  });

  it.each([
    { delete: "lands", deleteNeverLands: false, boxRemains: false, recordRemains: false, error: /Could not reach DAEX Cloud/ },
    { delete: "never lands", deleteNeverLands: true, boxRemains: true, recordRemains: true, error: /tries again when DAEX next starts/ },
  ])("a create whose answer was lost is found by its request id and deleted; its record goes only once the delete $delete", async ({ deleteNeverLands, boxRemains, recordRemains, error }) => {
    const fake = fakeCloud([], {
      createLosesAnswer: (body) => ({
        id: "box-made",
        status: "running",
        metadata: body.metadata as Record<string, string>,
        auth: { exitCode: 0, stdout: "{\"signedIn\":false}" },
        deleteNeverLands,
      }),
    });
    const file = memoryCredentialFile();
    const store = createCloudPendingCreateStore(() => file.store, quiet);

    await expect(createCloudMachine(creatorDeps(fake, store), "req-lost", { kind: "box", shape: "2x4", name: "Lost answer" }, () => undefined))
      .rejects.toThrow(error);

    expect(fake.calls).toContain("DELETE /instances/box-made");
    expect(fake.boxes.has("box-made")).toBe(boxRemains);
    expect(store.list()).toEqual(recordRemains ? [expect.objectContaining({ requestId: "req-lost", instanceIds: ["box-made"] })] : []);
  });

  it.each<{ store: string; raw: Record<string, string>; failWrites: boolean }>([
    { store: "refuses the write", raw: {}, failWrites: true },
    { store: "holds records it can't read", raw: { "cloud.pendingCreates.v2": "[{\"requestId\":\"req-earlier\"," }, failWrites: false },
  ])("no box is made when the credential file $store, and what it held is not overwritten", async ({ raw, failWrites }) => {
    const fake = fakeCloud([]);
    const file = memoryCredentialFile(raw, { failWrites });
    const store = createCloudPendingCreateStore(() => file.store, quiet);

    await expect(createCloudMachine(creatorDeps(fake, store), "req-new", { kind: "box", shape: "2x4", name: "Unrecorded" }, () => undefined))
      .rejects.toThrow(/didn't make one/);

    expect(fake.calls.filter((call) => call === "POST /instances")).toEqual([]);
    expect(Object.fromEntries(file.values)).toEqual(raw);
    expect(() => store.begin("req-new", Date.now())).toThrow();
  });

  it.each([
    { box: "goes", present: true, rowRemoval: "works" as const, ok: true, boxRemains: false, rowsRemoved: ["key-1"], rowLeft: undefined },
    { box: "was already gone", present: false, rowRemoval: "works" as const, ok: true, boxRemains: false, rowsRemoved: ["key-1"], rowLeft: undefined },
    { box: "goes but its account row can't be removed", present: true, rowRemoval: "throws" as const, ok: true, boxRemains: false, rowsRemoved: [], rowLeft: true },
    { box: "never goes", present: true, deleteNeverLands: true, rowRemoval: "works" as const, ok: false, boxRemains: true, rowsRemoved: [], rowLeft: undefined },
  ])("Delete box removes the account row only once the box is gone: a box that $box", async ({ present, deleteNeverLands, rowRemoval, ok, boxRemains, rowsRemoved, rowLeft }) => {
    const fake = fakeCloud(present
      ? [{ id: "box4ours", status: "running", metadata: { created_by: "ade", ade_machine_key: "key-1" }, auth: "unreachable", deleteNeverLands }]
      : []);
    const removed: string[] = [];
    const machines = createCloudMachines({
      client: async () => createProvider({ fetch: fake.fetch }),
      removeAccountMachine: async (machineKey) => {
        if (rowRemoval === "throws") throw new Error("The account directory refused the removal.");
        removed.push(machineKey);
      },
      logger: quiet,
      sleep: noWait,
    });

    const result = await machines.run({ instanceId: "box4ours", action: "delete", machineKey: "key-1" });

    expect(result.ok).toBe(ok);
    expect(result.accountRowLeft).toBe(rowLeft);
    expect(fake.boxes.has("box4ours")).toBe(boxRemains);
    // A box that still bills keeps its row, so it never drops out of sight.
    expect(removed).toEqual(rowsRemoved);
  });
});

describe("which machines are cloud computers", () => {
  it("answers without the machine list read, and does not keep asking for a laptop or a failing server", async () => {
    let nowMs = 1_000_000;
    let reads = 0;
    let serverDown = false;
    let hasAccess = false;
    const keys = ["cloud-key"];
    const provider = {
      listInstances: async () => {
        reads += 1;
        if (serverDown) throw new Error("ADE Cloud is down.");
        return keys.map((key, index) => ({ id: `box${index}`, status: "running", metadata: { created_by: "ade", ade_machine_key: key } }));
      },
    } as never;
    const machines = createCloudMachines({
      client: async () => provider,
      knownClient: () => (hasAccess ? provider : null),
      removeAccountMachine: async () => {},
      logger: quiet,
      sleep: noWait,
      now: () => nowMs,
    });

    // No ADE Cloud access: nothing is asked, so a laptop's connect never waits.
    expect(await machines.knowsBox("cloud-key")).toBe(false);
    expect(reads).toBe(0);

    // Nobody opened the machine list. Two callers at once share one read.
    hasAccess = true;
    expect(await Promise.all([machines.knowsBox("cloud-key"), machines.knowsBox("cloud-key")])).toEqual([true, true]);
    expect(reads).toBe(1);
    expect(await machines.knowsBox("cloud-key")).toBe(true);
    expect(reads).toBe(1);

    // A laptop is asked about once, then not again until that answer is old.
    expect(await machines.knowsBox("laptop-key")).toBe(false);
    expect(reads).toBe(2);
    expect(await machines.knowsBox("laptop-key")).toBe(false);
    expect(reads).toBe(2);
    nowMs += 11 * 60_000;
    expect(await machines.knowsBox("laptop-key")).toBe(false);
    expect(reads).toBe(3);

    // A computer made since is found at once; a failing server is left alone for a minute.
    keys.push("new-key");
    serverDown = true;
    expect(await machines.knowsBox("new-key")).toBe(false);
    expect(await machines.knowsBox("new-key")).toBe(false);
    expect(reads).toBe(4);
    serverDown = false;
    nowMs += 61_000;
    expect(await machines.knowsBox("new-key")).toBe(true);
    expect(reads).toBe(5);
  });
});

describe("a computer made or deleted from another device", () => {
  type Box = { id: string; status: string; metadata: Record<string, string> };
  /** Lets every check a read started finish (they run after the read answers). */
  const settled = () => new Promise<void>((resolve) => setImmediate(resolve));
  const notFound = () => new CloudProviderError("That computer isn't on this account.", "not_found", 404);

  it("is reported only when a newer good read for the same account leaves it out and its own read confirms it", async () => {
    let nowMs = 1_000_000;
    let account: string | null = "user-1";
    let boxes: Box[] = [
      { id: "box0", status: "running", metadata: { ade_machine_key: "key-0" } },
      { id: "box1", status: "asleep", metadata: { ade_machine_key: "key-1" } },
    ];
    const changes: Array<Array<{ instanceId: string; machineKey: string | null }>> = [];
    const machines = createCloudMachines({
      client: async () => ({
        listInstances: async () => boxes.map((box) => ({ ...box })),
        getAccount: async () => null,
        getInstance: async (id: string) => {
          const box = boxes.find((entry) => entry.id === id);
          if (!box) throw notFound();
          return { ...box };
        },
      }) as never,
      removeAccountMachine: async () => {},
      accountId: () => account,
      onMachinesChanged: ({ gone }) => changes.push(gone),
      logger: quiet,
      sleep: noWait,
      now: () => ++nowMs,
    });

    // The first good read is only the baseline.
    await machines.list();
    expect(changes).toEqual([]);

    // Deleted from another device: the next read ADE makes anyway (the sleep watch) says which one, with its key.
    const sleepWatchRead = machines.startRead();
    boxes = boxes.filter((box) => box.id !== "box1");
    machines.noteInstances(boxes as never, sleepWatchRead);
    await settled();
    expect(changes).toEqual([[{ instanceId: "box1", machineKey: "key-1" }]]);

    // A read that started before a computer was made, and answers after a read that lists it, is older news.
    const slowRead = machines.startRead();
    const before = boxes.map((box) => ({ ...box }));
    boxes = [...boxes, { id: "box2", status: "starting", metadata: {} }];
    await machines.list();
    expect(changes).toHaveLength(2);
    expect(changes[1]).toEqual([]);
    machines.noteInstances(before as never, slowRead);
    await settled();
    expect(changes).toHaveLength(2);

    // Signed in as someone else: their computers are not this account's computers going away.
    account = "user-2";
    boxes = [{ id: "box9", status: "running", metadata: { ade_machine_key: "key-9" } }];
    await machines.list();
    await settled();
    expect(changes).toHaveLength(2);
  });

  // One list that leaves a computer out (a kept answer, a server's partial read) must never make this app forget it.
  // `heldStatus`: what the next list shows for a kept computer: its own read's answer, or (a failed read) the last list's.
  it.each<[string, (box: Box) => Promise<Box>, boolean, string[] | null]>([
    ["its own read answers not found", async () => { throw notFound(); }, true, null],
    ["its own read answers deleted", async (box) => ({ ...box, status: "deleted" }), true, null],
    ["its own read still finds it, asleep since", async (box) => ({ ...box, status: "sleeping" }), false, ["sleeping", "sleeping"]],
    ["its own read fails", async () => { throw new Error("The account server didn't answer."); }, false, ["running", "asleep"]],
  ])("a computer an empty list leaves out, when %s", async (_label, ownRead, forgotten, heldStatus) => {
    let nowMs = 1_000_000;
    const all: Box[] = [
      { id: "box0", status: "running", metadata: { ade_machine_key: "key-0" } },
      { id: "box1", status: "asleep", metadata: { ade_machine_key: "key-1" } },
    ];
    let boxes = all;
    let reads = 0;
    const changes: Array<Array<{ instanceId: string; machineKey: string | null }>> = [];
    const unconfirmed: string[][] = [];
    const provider = {
      listInstances: async () => {
        reads += 1;
        return boxes.map((box) => ({ ...box }));
      },
      getAccount: async () => null,
      getInstance: async (id: string) => await ownRead(all.find((box) => box.id === id)!),
    } as never;
    const machines = createCloudMachines({
      client: async () => provider,
      knownClient: () => provider,
      removeAccountMachine: async () => {},
      accountId: () => "user-1",
      onMachinesChanged: ({ gone }) => changes.push(gone),
      onInstancesRead: (_instances, held) => unconfirmed.push([...held].sort()),
      logger: quiet,
      sleep: noWait,
      now: () => nowMs,
    });
    await machines.list();

    boxes = [];
    const shown = await machines.list();
    await settled();
    // The lane follower is told which computers the read left out unconfirmed, whatever their check says later.
    expect(unconfirmed.at(-1)).toEqual(["box0", "box1"]);
    reads = 0;
    nowMs += 1_000;
    if (forgotten) {
      expect(changes).toEqual([[{ instanceId: "box0", machineKey: "key-0" }, { instanceId: "box1", machineKey: "key-1" }]]);
      // Its key is no cloud computer's any more: one read asks.
      expect(await machines.knowsBox("key-1")).toBe(false);
      expect(reads).toBe(1);
    } else {
      // Nothing forgotten: still shown, its connections kept, its key a cloud computer's with no read.
      expect(changes).toEqual([]);
      expect(shown.machines.map((machine) => machine.instanceId).sort()).toEqual(["box0", "box1"]);
      expect(await machines.knowsBox("key-1")).toBe(true);
      expect(reads).toBe(0);
      const again = await machines.list();
      expect(again.machines.map((machine) => machine.status)).toEqual(heldStatus);
    }
  });
});

// A push or a work check on a Mac waits for the Mac this push started: the server runs a
// command only on a running Mac and never starts one for it. Only the provider is a stand-in.
describe("a push on a Mac it just started", () => {
  const MAC = `mac${"0123456789abcdef".repeat(2)}`;
  type Read = "fails" | { status: string; mac?: { state: string; startFailed?: boolean; message?: string } };
  it.each<[string, string, Read[], RegExp | null]>([
    ["a read that fails right after the start reads again, and runs once it is running", MAC, ["fails", { status: "running" }], null],
    ["a state from before the start (still stopped) reads again", MAC, [{ status: "stopped", mac: { state: "stopped" } }, { status: "starting", mac: { state: "starting" } }, { status: "running" }], null],
    ["a start that failed ends the wait, and nothing runs", MAC, [{ status: "stopped", mac: { state: "stopped", startFailed: true, message: "No Mac was free." } }], /^The Mac didn't start, so nothing was run\. No Mac was free\.$/],
    ["a Mac that never comes up stops after 6 minutes, and nothing runs", MAC, [{ status: "starting", mac: { state: "starting" } }], /didn't finish starting within 6 minutes, so nothing was run/],
    ["a Mac no read answers for 6 minutes says its state couldn't be read, not that it is starting", MAC, ["fails"], /couldn't read its state for 6 minutes, so nothing was run/],
    ["any other computer runs at once, with no read", "box0abcdef", [], null],
  ])("%s", async (_label, instanceId, reads, refusal) => {
    let nowMs = 1_000_000;
    let reading = 0;
    let running = false;
    const ran: string[] = [];
    const provider = {
      startInstance: async () => "running",
      getInstance: async () => {
        const read = reads[Math.min(reading, reads.length - 1)];
        reading += 1;
        if (!read || read === "fails") throw new Error("read failed");
        running = read.status === "running";
        return { id: instanceId, os: "mac", ...read };
      },
      exec: async (id: string) => {
        if (id.startsWith("mac") && !running) throw new Error("The Mac isn't running yet.");
        ran.push(id);
        return { exitCode: 1, stdout: "", stderr: "" };
      },
    } as never;
    const machines = createCloudMachines({
      client: async () => provider,
      removeAccountMachine: async () => {},
      logger: quiet,
      now: () => nowMs,
      sleep: async (ms) => { nowMs += ms; },
    });
    const pushed = await machines.runPushWork(instanceId, { check: false });
    if (refusal) {
      expect(pushed.error).toMatch(refusal);
      expect(ran).toEqual([]);
    } else {
      expect(ran).toEqual([instanceId]);
      if (reads.length === 0) expect(reading).toBe(0);
    }
  });
});
