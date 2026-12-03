import { describe, expect, it, vi } from "vitest";

// `ssh -G` is the process boundary for SSH aliases: none here resolves.
vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return {
    ...actual,
    spawnSync: ((_command: string, args: string[]) => ({
      status: 0,
      stdout: `hostname ${args[args.length - 1]}\n`,
      stderr: "",
      signal: null,
      error: undefined,
    })) as unknown as typeof actual.spawnSync,
  };
});

import { isSameHandoffRepository } from "./crossMachineHandoffDestination";

// The destination's last check before it imports a moved chat's branch: never
// into a checkout of another repository. arul28/ADE became arul28/DAEX, and
// this machine's account list joins those two addresses (and only those).
const accountList = (left: string | null, right: string | null) =>
  new Set([left, right]).size === 2
  && [left, right].every((address) => address === "github.com/arul28/ade" || address === "github.com/arul28/daex");

describe("isSameHandoffRepository", () => {
  it.each([
    ["the same address in another form", "git@github.com:arul28/ADE.git", "https://github.com/arul28/ade", undefined, true],
    ["a renamed repository's other address, joined by the account list", "git@github.com:arul28/DAEX.git", "https://github.com/arul28/ade", accountList, true],
    ["a renamed repository's other address with no account list", "git@github.com:arul28/DAEX.git", "https://github.com/arul28/ade", undefined, false],
    ["another repository, whatever the list holds", "git@github.com:arul28/Versic.git", "https://github.com/arul28/ade", accountList, false],
    ["no origin here", null, "https://github.com/arul28/ade", accountList, false],
    ["no origin in the handoff", "git@github.com:arul28/DAEX.git", null, accountList, false],
  ] as const)("%s", (_label, localOrigin, peerOrigin, sameRepository, expected) => {
    expect(isSameHandoffRepository(localOrigin, peerOrigin, sameRepository)).toBe(expected);
  });
});
