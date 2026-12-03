import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BotsScope, type BotsScopeOptions } from "./botScope";
import { botSettingKey } from "../../../../desktop/src/shared/botRegistry";
import type { BotId, BotSummary } from "../../../../desktop/src/shared/types/bots";

const DELETED = "bot_dddddddddddddddddddddddddd" as BotId;
const MOVED = "bot_mmmmmmmmmmmmmmmmmmmmmmmmmm" as BotId;
const UNCONFIRMED = "bot_eeeeeeeeeeeeeeeeeeeeeeeeee" as BotId;
const WANTED = "bot_wwwwwwwwwwwwwwwwwwwwwwwwww" as BotId;
const at = "2026-12-03T00:00:00.000Z";

const homes: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const dir of homes.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

/** This machine's DAEX home (the file system is the boundary): each scout's memory and working folder. */
function machineHome(ids: BotId[]) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "ade-bots-scope-"));
  homes.push(home);
  vi.stubEnv("ADE_HOME", home);
  const foldersOf = (botId: BotId) => [path.join(home, "bots", "state", "memory", botId), path.join(home, "bots", "workspaces", botId)];
  for (const botId of ids) {
    for (const folder of foldersOf(botId)) {
      fs.mkdirSync(folder, { recursive: true });
      fs.writeFileSync(path.join(folder, "notes.md"), "kept until the scout is deleted");
    }
  }
  return { held: (botId: BotId) => foldersOf(botId).filter((folder) => fs.existsSync(folder)).length };
}

const summary = (id: BotId): BotSummary => ({ v: 1, id, kind: "bot", name: id, look: { animal: "fox", color: "teal" }, createdAt: at, createdBy: { kind: "person" } }) as unknown as BotSummary;

function scope(args: {
  listed: BotId[];
  hostsHere: (botId: BotId) => boolean;
  deleted?: BotId[];
  tombstoned?: BotId[];
  createRuntime: () => Promise<unknown>;
  link?: unknown;
  onInfo?: (event: string, meta?: Record<string, unknown>) => void;
}) {
  const registry = {
    list: () => args.listed.map(summary),
    get: (id: BotId) => (args.listed.includes(id) ? summary(id) : null),
    read: () => ({ bots: args.listed.map(summary), deleted: (args.deleted ?? []).map((id) => ({ id, deletedAt: at })), skipped: [], pins: [] }),
    readSetting: (_scope: string, key: string) =>
      (args.tombstoned ?? []).some((id) => key === botSettingKey("deleted", id)) ? { v: 1, deletedAt: at } : undefined,
    onChange: () => () => {},
  };
  return new BotsScope({
    registry: registry as unknown as BotsScopeOptions["registry"],
    link: () => (args.link ?? null) as never,
    accountStores: () => null,
    hostsHere: args.hostsHere,
    localDeviceId: () => "device-here",
    logger: { info: args.onInfo ?? (() => {}), warn: () => {} },
    createRuntime: args.createRuntime as never,
  });
}

describe("a computer's bots scope", () => {
  // Data-loss and privacy path: a delete removes the scout's chat and folders
  // here for good, and nothing of a scout that only moved away or whose
  // delete the account has not confirmed with its tombstone row.
  it("purges only a scout the account tombstoned, booting once for its chat, and keeps a moved scout's data", async () => {
    const disk = machineHome([DELETED, MOVED, UNCONFIRMED]);
    const deleteBotChats = vi.fn(async () => 1);
    const createRuntime = vi.fn(async () => ({ agentChatService: { deleteBotChats }, dispose: async () => {} }));
    let purged!: () => void;
    const done = new Promise<void>((resolve) => { purged = resolve; });
    const bots = scope({
      listed: [MOVED],
      hostsHere: () => false,
      deleted: [DELETED, UNCONFIRMED],
      tombstoned: [DELETED],
      createRuntime,
      onInfo: (event) => { if (event === "bots.scope_purged") purged(); },
    });

    // No scout lives here, but a deleted one left its folders: the scope boots once to remove its chat.
    bots.start();
    await done;

    expect(createRuntime).toHaveBeenCalledTimes(1);
    expect(deleteBotChats.mock.calls).toEqual([[DELETED]]);
    expect(disk.held(DELETED)).toBe(0);
    expect(disk.held(MOVED)).toBe(2);
    expect(disk.held(UNCONFIRMED)).toBe(2);
    await bots.dispose();
  });

  // Lifecycle race: the brain shuts the scope down while its first boot is
  // still running. The late runtime is closed, and nothing is hosted on it.
  it("closes a runtime that finishes booting after dispose and hosts nothing on it", async () => {
    machineHome([]);
    let finishBoot!: () => void;
    const runtime = { agentChatService: { onBotStatusChange: () => () => {} }, dispose: vi.fn(async () => {}) };
    const createRuntime = vi.fn(() => new Promise((resolve) => { finishBoot = () => resolve(runtime); }));
    const link = { attachChatService: vi.fn(() => () => {}), attachBrain: vi.fn() };
    const bots = scope({ listed: [WANTED], hostsHere: () => true, createRuntime, link });

    const hosting = bots.hostScout(WANTED);
    expect(createRuntime).toHaveBeenCalledTimes(1);
    const disposing = bots.dispose();
    finishBoot();

    await expect(hosting).rejects.toThrow(/stopped/);
    await disposing;
    expect(runtime.dispose).toHaveBeenCalledTimes(1);
    expect(link.attachChatService).not.toHaveBeenCalled();
    expect(link.attachBrain).not.toHaveBeenCalled();
    expect(bots.hostsScoutNow(WANTED)).toBe(false);
    await expect(bots.hostScout(WANTED)).rejects.toThrow(/stopped/);
    expect(createRuntime).toHaveBeenCalledTimes(1);
  });
});
