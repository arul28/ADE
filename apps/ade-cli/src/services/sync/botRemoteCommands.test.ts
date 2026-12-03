import { describe, expect, it, vi } from "vitest";
import { runBotsRemoteCommand, type BotsSyncHost } from "./botRemoteCommands";

const HERE = "bot_aaaaaaaaaaaaaaaaaaaaaaaaaa";
const RESTING = "bot_bbbbbbbbbbbbbbbbbbbbbbbbbb";
const ELSEWHERE = "bot_cccccccccccccccccccccccccc";

function makeHost() {
  const subscribe = vi.fn(async (args: { subscriptionId: string; connectionId: string }) => ({ subscriptionId: args.subscriptionId, connectionId: args.connectionId }));
  const stop = vi.fn(async () => ({ stopped: true }));
  const host: BotsSyncHost = {
    list: () => ({ bots: [], deleted: [], skipped: [] }),
    available: () => true,
    call: vi.fn(async () => null),
    writeRegistry: vi.fn(async () => undefined),
    chatTarget: (botId) => (botId === HERE || botId === RESTING ? { projectId: "daex-bots-scope" } : null),
    screen: (botId) => (botId === HERE ? { subscribe: subscribe as never, stop } : null),
    unsubscribeScreen: vi.fn(() => ({ ok: true })),
  };
  return { host, subscribe, stop };
}

const sink = (connectionId: string) => ({ connectionId, sendRecord: () => true, sendEnded: () => {}, pendingBytes: () => 0 });

describe("a scout's screen over sync", () => {
  it("streams only to the socket that asked, only to the person's own devices, and only a screen the scout has open", async () => {
    const { host, subscribe, stop } = makeHost();
    // The connection is the socket's, never one the payload names.
    await expect(runBotsRemoteCommand(host, "bots.screenSubscribe", { botId: HERE, subscriptionId: "s1", connectionId: "forged" }, { macDesktopStream: sink("socket-1") }))
      .resolves.toMatchObject({ connectionId: "socket-1" });
    expect(subscribe).toHaveBeenCalledWith(expect.objectContaining({ subscriptionId: "s1", connectionId: "socket-1" }));
    await runBotsRemoteCommand(host, "bots.screenUnsubscribe", { subscriptionId: "s1", connectionId: "forged" }, { macDesktopStream: sink("socket-2") });
    expect(host.unsubscribeScreen).toHaveBeenCalledWith("s1", "socket-2");

    // A lane-sharing guest's read-only connection never watches or stops one.
    for (const action of ["bots.screenSubscribe", "bots.screenStop"] as const) {
      await expect(runBotsRemoteCommand(host, action, { botId: HERE, subscriptionId: "s2" }, { readOnly: true, macDesktopStream: sink("guest") }))
        .rejects.toThrow(/your own devices/);
    }
    expect(subscribe).toHaveBeenCalledTimes(1);
    expect(stop).not.toHaveBeenCalled();

    // A scout with nothing open here, or living elsewhere, gets a sentence; no stream starts.
    await expect(runBotsRemoteCommand(host, "bots.screenSubscribe", { botId: RESTING, subscriptionId: "s3" }, { macDesktopStream: sink("socket-1") }))
      .rejects.toThrow(/has no screen open/);
    await expect(runBotsRemoteCommand(host, "bots.screenStop", { botId: ELSEWHERE }, {})).rejects.toThrow(/doesn't live on this computer/);
    await expect(runBotsRemoteCommand(host, "bots.screenStop", { botId: HERE }, {})).resolves.toEqual({ stopped: true });
  });
});
