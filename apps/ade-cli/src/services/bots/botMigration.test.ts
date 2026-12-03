import { describe, expect, it, vi } from "vitest";
import { createBotRegistryStore, type BotRegistrySettings } from "./botRegistryStore";
import { projectCtoBotId, writeProjectCtoRows } from "./botMigration";
import { botSettingKey } from "../../../../desktop/src/shared/botRegistry";

/** The account's settings rows, as the machine's cache holds them (the process boundary). */
function accountRows(seed: Array<{ key: string; value: unknown }> = []) {
  const rows = new Map<string, { scope: string; key: string; value: unknown; updatedAt: string }>();
  let revision = 0;
  let clock = Date.parse("2026-12-03T00:00:00.000Z");
  const put = (scope: string, key: string, value: unknown) => {
    clock += 1000;
    rows.set(`${scope}\u0000${key}`, { scope, key, value, updatedAt: new Date(clock).toISOString() });
    revision += 1;
    return true;
  };
  for (const row of seed) put("all", row.key, row.value);
  const settings = {
    list: (scope?: string) => [...rows.values()].filter((row) => !scope || row.scope === scope),
    get: (scope: string, key: string) => rows.get(`${scope}\u0000${key}`)?.value,
    set: vi.fn(put),
    revision: () => revision,
    sync: async () => ({}),
  };
  return { settings, registry: createBotRegistryStore({ settings: () => settings as unknown as BotRegistrySettings }) };
}

const project = { projectId: "project-app", displayName: "app", origin: "git@github.com:acme/app.git", deviceId: "device-a" };
const ID = projectCtoBotId(project)!;
const identity = () => ({ name: "Atlas", avatar: null, personality: null });

describe("a project's CTO becomes a scout once, and never again after a delete", () => {
  it("writes its rows on the first open, homed on the computer that made it, and nothing on a later open anywhere", async () => {
    const { settings, registry } = accountRows();
    const thisMachine = { deviceId: "device-a", name: async () => "Studio" };
    await expect(writeProjectCtoRows({ registry, project, identity, thisMachine })).resolves.toMatchObject({ outcome: "written", botId: ID, rows: ["bot", "project", "home"] });
    const record = registry.get(ID)!;
    expect(record).toMatchObject({ kind: "cto", name: "Atlas", project: { origin: project.origin }, home: { kind: "machine", deviceId: "device-a", name: "Studio" } });

    await registry.write([{ part: "bot", botId: ID, value: { v: 1, id: ID, kind: "cto", name: "Release lead", look: record.look, createdAt: record.createdAt, createdBy: record.createdBy } }]);
    const writesBefore = settings.set.mock.calls.length;
    // Another machine with the same repository computes the same id, finds it
    // there, and never claims its home.
    await expect(writeProjectCtoRows({
      registry,
      project: { ...project, deviceId: "device-b", projectId: "project-other" },
      identity,
      thisMachine: { deviceId: "device-b", name: () => "Laptop" },
    })).resolves.toEqual({ outcome: "present", botId: ID });
    expect(settings.set.mock.calls.length).toBe(writesBefore);
    expect(registry.read().bots.filter((bot) => bot.id === ID).map((bot) => [bot.name, bot.home?.kind === "machine" ? bot.home.deviceId : null])).toEqual([["Release lead", "device-a"]]);
  });

  it.each([
    ["deleted on another machine before this one ever saw it (the tombstone alone)", false],
    ["deleted after its rows were written", true],
  ])("leaves a CTO %s deleted", async (_label, migratedFirst) => {
    const { settings, registry } = accountRows(migratedFirst ? [] : [{ key: botSettingKey("deleted", ID), value: { v: 1, deletedAt: "2026-12-01T00:00:00.000Z" } }]);
    if (migratedFirst) {
      await writeProjectCtoRows({ registry, project, identity });
      await registry.write([{ part: "deleted", botId: ID, value: { v: 1, deletedAt: "2026-12-02T00:00:00.000Z" } }]);
    }
    const writesBefore = settings.set.mock.calls.length;
    await expect(writeProjectCtoRows({ registry, project, identity })).resolves.toEqual({ outcome: "deleted", botId: ID });
    expect(settings.set.mock.calls.length).toBe(writesBefore);
    expect(registry.get(ID)).toBeNull();
    expect(registry.isDeleted(ID)).toBe(true);
  });
});
