import { describe, expect, it } from "vitest";
import type { AgentChatRemoteWorkUse } from "./types/chat";
import { activeRemoteWorkOnRow, sessionToolUseOf } from "./chatRemoteWork";
import { liveSessionToolUse } from "./sessionToolUse";

const TURN_START = "2026-12-01T10:00:00.000Z";
const IN_TURN = "2026-12-01T10:00:30.000Z";

const studio: AgentChatRemoteWorkUse = {
  machineKey: "mk-studio",
  machineName: "Studio",
  machinePlatform: "darwin",
  projectId: "p1",
  projectRootPath: "/p1",
  terminalIds: [],
  workCopyLaneId: null,
  usesSimulator: false,
  lastStartedAt: IN_TURN,
} as AgentChatRemoteWorkUse;

const running = { runtimeState: "running", currentTurnStartedAt: TURN_START } as const;
const idle = { runtimeState: "idle", currentTurnStartedAt: null } as const;
const machineUse = { tool: "machine" as const, machineKey: "mk-studio", since: IN_TURN, lastUsedAt: IN_TURN, held: false };

/**
 * A brain older than the tool-use record sends no `toolUse`. Its other-machine
 * mark is read from what it does send, and never invented for a current brain.
 */
describe("other-machine marks across brain versions", () => {
  it.each([
    { name: "a current brain's row names the machine in its marks", row: { ...running, remoteWork: [studio], toolUse: [machineUse] }, machines: ["mk-studio"] },
    { name: "a current brain's row with no marks shows none, whatever its remote work", row: { ...running, remoteWork: [studio] }, machines: [] },
    { name: "an older brain's row keeps the machine its turn uses", row: { ...running, remoteWork: [studio], remoteWorkActiveMachineKeys: ["mk-studio"] }, machines: ["mk-studio"] },
    { name: "an older brain's row goes dark when its turn ends", row: { ...idle, remoteWork: [studio], remoteWorkActiveMachineKeys: ["mk-studio"] }, machines: [] },
    { name: "an older brain's row names only machines it has entries for", row: { ...running, remoteWork: [studio], remoteWorkActiveMachineKeys: ["mk-gone"] }, machines: [] },
  ])("row: $name", ({ row, machines }) => {
    expect(activeRemoteWorkOnRow(row).map((use) => use.machineKey)).toEqual(machines);
  });

  it.each([
    { name: "a current brain's summary with no marks shows none", summary: { toolUse: [], remoteWork: [studio] }, turn: running, machines: [] },
    { name: "an older brain's summary shows the machine its running turn used", summary: { remoteWork: [studio] }, turn: running, machines: ["mk-studio"] },
    { name: "an older brain's summary shows nothing once the turn ended", summary: { remoteWork: [studio] }, turn: idle, machines: [] },
    { name: "an older brain's summary with no remote work shows nothing", summary: {}, turn: running, machines: [] },
    // An older brain sends one entry per project there: one mark per machine, as the record keeps them.
    { name: "an older brain's summary with two projects on one machine shows it once", summary: { remoteWork: [studio, { ...studio, projectId: "p2", projectRootPath: "/p2" }] }, turn: running, machines: ["mk-studio"] },
  ])("chat summary: $name", ({ summary, turn, machines }) => {
    expect(liveSessionToolUse(sessionToolUseOf(summary, "chatSummary"), turn).map((use) => use.machineKey)).toEqual(machines);
  });
});
