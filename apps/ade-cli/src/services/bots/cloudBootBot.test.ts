import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { BotHome, BotId, BotSummary } from "../../../../desktop/src/shared/types/bots";
import { startCloudBotHome } from "./cloudBootBot";

const BOT_ID = "bot_bbbbbbbbbbbbbbbbbbbbbbbbbb" as BotId;

function makeBot(home: BotHome | null): BotSummary {
  return {
    v: 1,
    id: BOT_ID,
    kind: "bot",
    name: "test cloud scout",
    look: { animal: "fox", color: "amber", skin: "natural" },
    createdAt: "2026-12-04T00:00:00.000Z",
    createdBy: { kind: "person" },
    project: null,
    home,
    brain: null,
    muted: false,
    status: null,
    readSeq: 0,
  };
}

describe("cloudBootBot", () => {
  it("does not overwrite bots.home when the person moved the scout to a local computer while the cloud box was booting", async () => {
    const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "ade-cloud-boot-bot-"));
    const write = vi.fn(async () => {});
    const hostScout = vi.fn();
    const bot = makeBot({
      kind: "machine",
      deviceId: "dev-mac",
      name: "My Mac",
      hostname: null,
      chosenAt: "2026-12-04T12:00:00.000Z",
    });

    const stop = startCloudBotHome({
      botId: BOT_ID,
      registry: {
        available: () => true,
        isDeleted: () => false,
        get: () => bot,
        write,
        onChange: () => () => {},
      } as never,
      botsScope: { hostScout },
      cloudInstanceId: "inst-cloud-booting",
      localDeviceId: () => "dev-cloud",
      localMachineKey: () => "mk-cloud",
      stateDir,
      logger: { info: () => {}, warn: () => {} },
    });

    await new Promise((resolve) => setTimeout(resolve, 20));
    stop();

    expect(write).not.toHaveBeenCalled();
    expect(hostScout).not.toHaveBeenCalled();
    const marker = JSON.parse(fs.readFileSync(path.join(stateDir, `cloud-home-${BOT_ID}.json`), "utf8"));
    expect(marker.skipped).toBe("moved_away");
  });

  it("claims pending cloud home and adopts account copy when still homed on cloud", async () => {
    const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "ade-cloud-boot-bot-ok-"));
    const write = vi.fn(async () => {});
    const adopt = vi.fn(async () => ({ restored: true, fromName: "My Mac", savedAt: "2026-12-04T11:59:00.000Z" }));
    const hostScout = vi.fn(async () => ({ set: { accountCopy: { adopt } } }));
    const bot = makeBot({
      kind: "cloud",
      instanceId: null,
      deviceId: null,
      machineKey: null,
      chosenAt: "2026-12-04T11:59:00.000Z",
    });

    const stop = startCloudBotHome({
      botId: BOT_ID,
      registry: {
        available: () => true,
        isDeleted: () => false,
        get: () => bot,
        write,
        onChange: () => () => {},
      } as never,
      botsScope: { hostScout: hostScout as never },
      cloudInstanceId: "inst-cloud-1",
      localDeviceId: () => "dev-cloud-1",
      localMachineKey: () => "mk-cloud-1",
      stateDir,
      logger: { info: () => {}, warn: () => {} },
    });

    await new Promise((resolve) => setTimeout(resolve, 20));
    stop();

    expect(write).toHaveBeenCalledTimes(1);
    expect(adopt).toHaveBeenCalledTimes(1);
    expect(fs.existsSync(path.join(stateDir, `cloud-home-${BOT_ID}.json`))).toBe(true);
  });
});
