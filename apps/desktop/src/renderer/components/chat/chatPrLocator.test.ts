import { afterEach, describe, expect, it } from "vitest";
import type { LaneSummary, OpenProjectBinding, PrSummary } from "../../../shared/types";
import { rootAppStoreApi, type CrossMachineMachineLanes } from "../../state/appStore";
import { findPrOnOtherMachines } from "./chatPrLocator";

function binding(targetId: string): OpenProjectBinding {
  return {
    kind: "remote",
    key: `remote:${targetId}:proj`,
    targetId,
    runtimeName: targetId,
    projectId: "proj",
    rootPath: "/repo",
    displayName: "repo",
  };
}

function pr(number: number, repo: string, laneId: string): PrSummary {
  return {
    id: `pr-${repo}-${number}`,
    laneId,
    projectId: "proj",
    repoOwner: "acme",
    repoName: repo,
    githubPrNumber: number,
    githubUrl: `https://github.com/acme/${repo}/pull/${number}`,
    title: `PR ${number}`,
    state: "merged",
  } as PrSummary;
}

function machine(id: string, online: boolean, prs: PrSummary[]): CrossMachineMachineLanes {
  return {
    machineId: id,
    machineName: id,
    targetId: id,
    projectId: "proj",
    binding: binding(id),
    online,
    lanes: prs.map((row) => ({ id: row.laneId, name: `lane-${row.laneId}` }) as LaneSummary),
    sessions: [],
    prs,
    lastSyncedAtMs: 1,
    lanesSyncedAtMs: 1,
    error: null,
  };
}

const initial = rootAppStoreApi.getState();
afterEach(() => rootAppStoreApi.setState(initial, true));

/**
 * Which machine a chat's PR chip reads another lane's PR through. A wrong
 * answer sends reads and the merge to a machine without the PR's row, or pins
 * an offline one; the chip then shows GitHub's view instead.
 */
describe("findPrOnOtherMachines", () => {
  it.each([
    {
      label: "an online owner is pinned",
      machines: [machine("cloud", true, [pr(7, "app", "l1")])],
      target: { number: 7, owner: "acme", repo: "app" },
      skip: null,
      expected: { machineId: "cloud", pinKey: "remote:cloud:proj", blocked: false },
    },
    {
      label: "an offline owner is found but blocked",
      machines: [machine("cloud", false, [pr(7, "app", "l1")])],
      target: { number: 7, owner: null, repo: null },
      skip: null,
      expected: { machineId: "cloud", pinKey: "remote:cloud:proj", blocked: true },
    },
    {
      label: "the chat's own machine is not asked again",
      machines: [machine("cloud", true, [pr(7, "app", "l1")])],
      target: { number: 7, owner: null, repo: null },
      skip: "remote:cloud:proj",
      expected: null,
    },
    {
      label: "a bare number two repositories share resolves to nothing",
      machines: [machine("cloud", true, [pr(7, "app", "l1")]), machine("studio", true, [pr(7, "docs", "l2")])],
      target: { number: 7, owner: null, repo: null },
      skip: null,
      expected: null,
    },
  ])("$label", async ({ machines, target, skip, expected }) => {
    rootAppStoreApi.setState({
      projectBinding: null,
      lanes: [],
      crossMachineLanesByMachineId: Object.fromEntries(machines.map((entry) => [entry.machineId, entry])),
    });
    const found = await findPrOnOtherMachines(target, skip);
    expect(found ? {
      machineId: found.machine.machineId,
      pinKey: found.machine.pin?.key ?? null,
      blocked: found.blockedReason != null,
    } : null).toEqual(expected);
    if (found) expect(found.pr.githubPrNumber).toBe(target.number);
  });
});
