import { describe, expect, it } from "vitest";
import type { AdeCloudLaneComputer } from "./adeCloudLaneIndex";
import { machineCloudComputerAwake, machineIsCloudResting } from "./cloudRestingRows";

const computer = (state: AdeCloudLaneComputer["state"]) => ({
  instanceId: "instance-1",
  machineKey: "machine-key-1",
  laneId: "lane-1",
  state,
}) as unknown as AdeCloudLaneComputer;

describe("machineCloudComputerAwake", () => {
  // A cloud computer this window is not connected to: the resting rule holds
  // for the lists, and the pane asks the account whether it is on.
  const entry = { machineId: "cloud-saved:machine-key-1", online: false, sessions: [], computerGone: false, binding: null };

  it.each([
    ["running", true],
    ["starting", true],
    ["asleep", false],
    ["stopped", false],
    ["error", false],
  ] as const)("a computer the account reads %s: awake %s", (state, awake) => {
    expect(machineIsCloudResting(entry, [computer(state)])).toBe(true);
    expect(machineCloudComputerAwake(entry, [computer(state)])).toBe(awake);
  });

  it("is never awake once deleted, or when the account does not know the computer", () => {
    expect(machineCloudComputerAwake({ ...entry, computerGone: true }, [computer("running")])).toBe(false);
    expect(machineCloudComputerAwake({ ...entry, machineId: "cloud-saved:other-key" }, [computer("running")])).toBe(false);
  });
});
