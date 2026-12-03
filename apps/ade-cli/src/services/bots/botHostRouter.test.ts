import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createBotHostRouter, type BotHostRouterDeps } from "./botHostRouter";
import { projectCtoBotId } from "./botMigration";
import type { BotHome, BotId } from "../../../../desktop/src/shared/types/bots";

const HERE = "device-here";
const THERE = "device-there";
const SCOUT = "bot_aaaaaaaaaaaaaaaaaaaaaaaaaa" as BotId;
const ORIGIN = "git@github.com:acme/app.git";
const CTO = projectCtoBotId({ origin: ORIGIN, deviceId: HERE, projectId: "project-app" })!;
const at = "2026-12-03T00:00:00.000Z";

const machineHome = (deviceId: string): BotHome => ({ kind: "machine", deviceId, name: deviceId === HERE ? "Studio" : "Mac mini", chosenAt: at });
const cloudHome = (ids: { instanceId: string | null; deviceId: string | null; machineKey: string | null }): BotHome =>
  ({ kind: "cloud", ...ids, name: "DAEX Cloud", chosenAt: at }) as BotHome;

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function setup(rows: { id: BotId; kind?: "bot" | "cto"; home: BotHome | null; deleted?: boolean }[]) {
  const bots = new Map(rows.filter((row) => !row.deleted).map((row) => [row.id, {
    id: row.id,
    kind: row.kind ?? (row.id.startsWith("cto_") ? "cto" : "bot"),
    name: row.id.startsWith("cto_") ? "App CTO" : "Atlas",
    home: row.home,
    project: row.id.startsWith("cto_") ? { origin: ORIGIN, name: "app" } : null,
  }]));
  const deleted = new Set(rows.filter((row) => row.deleted).map((row) => row.id));
  const registry = {
    available: () => true,
    get: (id: BotId) => bots.get(id) ?? null,
    isDeleted: (id: BotId) => deleted.has(id),
    read: () => ({ bots: [...bots.values()], deleted: [], skipped: [] }),
    onChange: () => () => {},
  };
  const bridgeCall = vi.fn(async (input: { machine: string; params?: Record<string, unknown> }) => ({ result: { from: input.machine } }));
  const scopesGet = vi.fn(async () => { throw new Error("no project runtime in this test"); });
  const hostScout = vi.fn(async () => { throw new Error("no bots scope runtime in this test"); });
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "ade-bot-router-"));
  dirs.push(stateDir);
  const router = createBotHostRouter({
    registry: registry as unknown as BotHostRouterDeps["registry"],
    // This machine has the app's checkout.
    projects: { list: () => [{ projectId: "project-app", rootPath: "/p/app", displayName: "app", gitOriginUrl: ORIGIN, lastOpenedAt: 1 }] },
    scopes: { get: scopesGet as never, getIfBooted: () => null },
    botsScope: () => ({ hostScout }) as never,
    localDeviceId: () => HERE,
    localMachineKey: () => "machine-here",
    cloudInstanceId: () => null,
    crossScopeChats: () => null,
    machineBridge: async () => ({
      call: bridgeCall as never,
      listAccountMachines: async () => [
        { machineKey: "machine-there", deviceId: THERE, name: "Mac mini", online: true },
        { machineKey: "machine-cloud", deviceId: "device-cloud", name: "DAEX Cloud", online: false },
      ],
    }),
    cloudApi: async () => null,
    serverVersion: "test",
    stateDir,
    logger: { info: () => {}, warn: () => {} } as never,
  });
  return { router, bridgeCall, scopesGet, hostScout };
}

describe("where a scout's calls go", () => {
  it.each([
    ["a scout homed on this machine", SCOUT, machineHome(HERE), { kind: "local", host: "bots" }],
    ["a scout homed on another machine", SCOUT, machineHome(THERE), { kind: "machine" }],
    ["a scout with no home", SCOUT, null, { kind: "no_home" }],
    ["a scout on a pending cloud computer (no ids yet)", SCOUT, cloudHome({ instanceId: "i-1", deviceId: null, machineKey: null }), { kind: "cloud" }],
    ["a scout on a cloud computer that is another machine", SCOUT, cloudHome({ instanceId: "i-1", deviceId: "device-cloud", machineKey: "machine-cloud" }), { kind: "cloud" }],
    ["a scout on a cloud computer this machine is (by machine key)", SCOUT, cloudHome({ instanceId: "i-9", deviceId: null, machineKey: "machine-here" }), { kind: "local", host: "bots" }],
    // A project's CTO homed elsewhere goes to its home, even with a checkout here.
    ["a project CTO homed on another machine", CTO, machineHome(THERE), { kind: "machine" }],
    ["a project CTO homed here", CTO, machineHome(HERE), { kind: "local", host: "project", projectId: "project-app" }],
    ["a project CTO with no home and a checkout here", CTO, null, { kind: "local", host: "project", projectId: "project-app" }],
  ])("%s", (_label, id, home, expected) => {
    const { router } = setup([{ id, home }]);
    expect(router.resolve(id)).toMatchObject(expected);
  });

  it("refuses a deleted or unknown scout, even a project CTO whose checkout is here", () => {
    const { router } = setup([{ id: CTO, home: null, deleted: true }]);
    expect(router.resolve(CTO)).toMatchObject({ kind: "deleted" });
    expect(router.resolve("bot_zzzzzzzzzzzzzzzzzzzzzzzzzz" as BotId)).toMatchObject({ kind: "unknown" });
  });

  it("runs a call for a scout homed elsewhere only on its home, never here", async () => {
    const { router, bridgeCall, scopesGet, hostScout } = setup([
      { id: SCOUT, home: machineHome(THERE) },
      { id: CTO, home: machineHome(THERE) },
    ]);
    for (const botId of [SCOUT, CTO]) {
      await expect(router.port.call({ botId, method: "getState" })).resolves.toEqual({ from: "machine-there" });
      // A client's call to this brain is refused, so it goes to the home itself.
      await expect(router.call({ botId, method: "getState" }, { role: "cto", userClient: true, remoteBrain: false }))
        .rejects.toMatchObject({ code: "bot_not_hosted_here" });
    }
    expect(bridgeCall.mock.calls.map(([input]) => [input.machine, input.params?.botId])).toEqual([["machine-there", SCOUT], ["machine-there", CTO]]);
    expect(scopesGet).not.toHaveBeenCalled();
    expect(hostScout).not.toHaveBeenCalled();
  });

  it("sends nothing to an offline home and never falls back to this machine", async () => {
    const { router, bridgeCall, scopesGet, hostScout } = setup([{ id: SCOUT, home: cloudHome({ instanceId: "i-1", deviceId: "device-cloud", machineKey: "machine-cloud" }) }]);
    // A read never wakes a resting cloud computer; this machine never answers for it.
    await router.port.call({ botId: SCOUT, method: "getState" });
    expect(bridgeCall).toHaveBeenCalledWith(expect.objectContaining({ machine: "machine-cloud", wake: false }));
    const offline = setup([{ id: SCOUT, home: { ...machineHome(THERE), deviceId: "device-gone" } }]);
    await expect(offline.router.port.call({ botId: SCOUT, method: "getState" })).rejects.toMatchObject({ code: "home_offline" });
    expect(offline.bridgeCall).not.toHaveBeenCalled();
    expect([scopesGet, hostScout, offline.scopesGet, offline.hostScout].every((fn) => fn.mock.calls.length === 0)).toBe(true);
  });
});
