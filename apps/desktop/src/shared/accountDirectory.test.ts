import { describe, expect, it } from "vitest";
import { parseAccountMachine } from "./accountDirectory";

const base = {
  machineKey: "machine-1",
  deviceId: "device-1",
  name: "windows",
  platform: "win32",
  deviceType: "desktop",
  reachableEndpoints: [],
  lastSeenAt: 1_800_000_000_000,
  online: false,
};

describe("parseAccountMachine update state", () => {
  it.each([
    [
      "an install",
      { updateState: "installing", updateTargetVersion: " 1.2.138-beta.28 ", updateStateAt: 1_800_000_000_000 },
      { updateState: "installing", updateTargetVersion: "1.2.138-beta.28", updateStateAt: 1_800_000_000_000 },
    ],
    [
      "an install with a malformed version and time",
      { updateState: "installing", updateTargetVersion: "x".repeat(65), updateStateAt: -5 },
      { updateState: "installing" },
    ],
    ["a download", { updateState: "downloading", updateTargetVersion: "2.0.0", updateStateAt: 1 }, {}],
    ["an unknown state", { updateState: "INSTALLING", updateStateAt: 1 }, {}],
    ["nothing (an older directory)", {}, {}],
  ])("reads %s", (_label, fields, expected) => {
    const machine = parseAccountMachine({ ...base, ...fields });
    expect(machine).not.toBeNull();
    expect({
      updateState: machine?.updateState,
      updateTargetVersion: machine?.updateTargetVersion,
      updateStateAt: machine?.updateStateAt,
    }).toEqual({ updateState: undefined, updateTargetVersion: undefined, updateStateAt: undefined, ...expected });
  });
});
