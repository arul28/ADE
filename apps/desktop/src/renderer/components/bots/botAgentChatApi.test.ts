// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BotId } from "../../../shared/types/bots";
import {
  clearBotPendingStarts,
  createBotAgentChatApi,
  getBotActiveLaunchId,
} from "./botAgentChatApi";

const BOT_ID = "bot_aaaaaaaaaaaaaaaaaaaaaaaa" as BotId;
const STORAGE_KEY = "daex.webPendingBotStarts.v1";

function createRestingCloudApi() {
  return createBotAgentChatApi(BOT_ID, {
    target: null,
    resting: true,
    machineKey: null,
    sessionId: null,
  });
}

describe("botAgentChatApi (web client pending cloud starts)", () => {
  beforeEach(() => {
    window.__adeWebClient = true;
    window.sessionStorage.clear();
    clearBotPendingStarts(BOT_ID);
  });

  afterEach(() => {
    clearBotPendingStarts(BOT_ID);
    window.sessionStorage.clear();
    delete window.__adeWebClient;
    delete (window as unknown as { ade?: unknown }).ade;
  });

  it("publishes launchId before botLaunchStart resolves, persists webPendingStarts to sessionStorage, and clears on Cancel", async () => {
    let resolveLaunch!: (value: { ok: true; result: { launchId: string; state: string } }) => void;
    const accountCall = vi.fn((args: { call: string; launchId?: string }) => {
      if (args.call === "botLaunchStart") {
        return new Promise((resolve) => {
          resolveLaunch = resolve as typeof resolveLaunch;
        });
      }
      return Promise.resolve({ ok: false });
    });
    (window as unknown as { ade: unknown }).ade = {
      adeCloud: { accountCall },
      bots: {
        call: vi.fn(),
        onEvent: vi.fn(() => () => {}),
        list: vi.fn(async () => ({
          ok: true,
          value: {
            bots: [{
              v: 1,
              id: BOT_ID,
              kind: "bot",
              name: "Web Test Scout",
              look: { animal: "owl", color: "violet", skin: "natural" },
              createdAt: new Date().toISOString(),
              createdBy: { kind: "person" },
              deletedAt: null,
              project: null,
              home: { kind: "cloud", instanceId: null, deviceId: null, machineKey: null, chosenAt: new Date().toISOString() },
              brain: null,
              muted: false,
              status: null,
              readSeq: 0,
            }],
            pins: [],
            merged: {},
          },
        })),
      },
    };

    const api = createRestingCloudApi();
    const sendPromise = api.send({ sessionId: `bot-resting:${BOT_ID}`, text: "Boot web scout", clientSendId: "cs-web-1" } as never, null as never);

    // launchId must already be published while POST /cloud/launches is still in flight
    // so BotCloudLaunchStrip renders Cancel and polls stages immediately.
    const inFlightId = getBotActiveLaunchId(BOT_ID);
    expect(inFlightId).toBeTruthy();
    expect(accountCall).toHaveBeenCalledWith(expect.objectContaining({
      call: "botLaunchStart",
      launchId: inFlightId,
      botId: BOT_ID,
    }));

    resolveLaunch({ ok: true, result: { launchId: inFlightId!, state: "making" } });
    await sendPromise;

    const stored = JSON.parse(window.sessionStorage.getItem(STORAGE_KEY) || "{}");
    expect(stored[BOT_ID]).toEqual([
      expect.objectContaining({ text: "Boot web scout", clientSendId: "cs-web-1" }),
    ]);

    const history = await api.getEventHistory({ sessionId: `bot-resting:${BOT_ID}` }, null as never);
    expect(history.events.some((e) => e.event.type === "user_message" && e.event.text === "Boot web scout")).toBe(true);

    clearBotPendingStarts(BOT_ID);
    expect(getBotActiveLaunchId(BOT_ID)).toBeNull();
    expect(window.sessionStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  it("drops a cancelled in-flight botLaunchStart without persisting or re-publishing its launchId", async () => {
    let resolveLaunch!: (value: { ok: true; result: { launchId: string; state: string } }) => void;
    const accountCall = vi.fn(() => new Promise((resolve) => {
      resolveLaunch = resolve as typeof resolveLaunch;
    }));
    (window as unknown as { ade: unknown }).ade = {
      adeCloud: { accountCall },
      bots: {
        call: vi.fn(),
        onEvent: vi.fn(() => () => {}),
        list: vi.fn(async () => ({
          ok: true,
          value: {
            bots: [{
              v: 1,
              id: BOT_ID,
              kind: "bot",
              name: "Web Test Scout",
              look: { animal: "owl", color: "violet", skin: "natural" },
              createdAt: new Date().toISOString(),
              createdBy: { kind: "person" },
              deletedAt: null,
              project: null,
              home: { kind: "cloud", instanceId: null, deviceId: null, machineKey: null, chosenAt: new Date().toISOString() },
              brain: null,
              muted: false,
              status: null,
              readSeq: 0,
            }],
            pins: [],
            merged: {},
          },
        })),
      },
    };

    const api = createRestingCloudApi();
    const sendPromise = api.send({ sessionId: `bot-resting:${BOT_ID}`, text: "Will cancel", clientSendId: "cs-cancel" } as never, null as never);
    const firstId = getBotActiveLaunchId(BOT_ID);
    expect(firstId).toBeTruthy();

    // User clicks Cancel while botLaunchStart is still pending on the server.
    clearBotPendingStarts(BOT_ID);
    expect(getBotActiveLaunchId(BOT_ID)).toBeNull();

    resolveLaunch({ ok: true, result: { launchId: firstId!, state: "cancelled" } });
    await sendPromise;

    expect(getBotActiveLaunchId(BOT_ID)).toBeNull();
    expect(window.sessionStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  it("keeps both overlapping web sends when the server returns an existing launchId different from the proposed id", async () => {
    const resolvers: Array<(value: { ok: true; result: { launchId: string; state: string } }) => void> = [];
    const accountCall = vi.fn(() => new Promise((resolve) => {
      resolvers.push(resolve as (value: { ok: true; result: { launchId: string; state: string } }) => void);
    }));
    (window as unknown as { ade: unknown }).ade = {
      adeCloud: { accountCall },
      bots: {
        call: vi.fn(),
        onEvent: vi.fn(() => () => {}),
        list: vi.fn(async () => ({
          ok: true,
          value: {
            bots: [{
              v: 1,
              id: BOT_ID,
              kind: "bot",
              name: "Web Test Scout",
              look: { animal: "owl", color: "violet", skin: "natural" },
              createdAt: new Date().toISOString(),
              createdBy: { kind: "person" },
              deletedAt: null,
              project: null,
              home: { kind: "cloud", instanceId: null, deviceId: null, machineKey: null, chosenAt: new Date().toISOString() },
              brain: null,
              muted: false,
              status: null,
              readSeq: 0,
            }],
            pins: [],
            merged: {},
          },
        })),
      },
    };

    const api = createRestingCloudApi();
    const first = api.send({ sessionId: `bot-resting:${BOT_ID}`, text: "First overlap", clientSendId: "cs-ov-1" } as never, null as never);
    const second = api.send({ sessionId: `bot-resting:${BOT_ID}`, text: "Second overlap", clientSendId: "cs-ov-2" } as never, null as never);

    expect(resolvers).toHaveLength(2);
    resolvers[0]!({ ok: true, result: { launchId: "existing-server-launch", state: "making" } });
    await first;
    expect(getBotActiveLaunchId(BOT_ID)).toBe("existing-server-launch");

    resolvers[1]!({ ok: true, result: { launchId: "existing-server-launch", state: "making" } });
    await second;

    const stored = JSON.parse(window.sessionStorage.getItem(STORAGE_KEY) || "{}");
    expect(stored[BOT_ID]).toEqual([
      expect.objectContaining({ text: "First overlap", clientSendId: "cs-ov-1" }),
      expect.objectContaining({ text: "Second overlap", clientSendId: "cs-ov-2" }),
    ]);
  });
});
