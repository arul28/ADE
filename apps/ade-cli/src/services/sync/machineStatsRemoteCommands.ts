import type { SyncRemoteCommandDescriptor } from "../../../../desktop/src/shared/types";
import type { Logger } from "../../../../desktop/src/main/services/logging/logger";
import { machineStatsReader } from "../../../../desktop/src/main/services/machineStats/machineStatsService";
import { memoryPressureReader } from "../../../../desktop/src/main/services/machineStats/memoryPressure";
import { readMemoryHogs, stopProcessGroup } from "../../../../desktop/src/main/services/machineStats/memoryHogs";

/**
 * Machine-wide memory-pressure, top-memory-users, and confirmed Close commands
 * for a paired phone or the hosted web client (`machine_stats.*`).
 *
 * Shared by both the project-host sync service (`syncRemoteCommandService.ts`)
 * and the brain's projectless/roster ingress (`brainProjectActionsSyncHandler.ts`),
 * mirroring `machineUpdateRemoteCommands.ts`, so Settings › Machines and chat
 * headers reach the machine even when no project host is attached yet.
 */
export const MACHINE_STATS_REMOTE_COMMAND_ACTIONS = [
  "machine_stats.get",
  "machine_stats.getMemoryPressure",
  "machine_stats.listMemoryHogs",
  "machine_stats.stopProcessGroup",
] as const;

export type MachineStatsRemoteCommandAction = (typeof MACHINE_STATS_REMOTE_COMMAND_ACTIONS)[number];

export function isMachineStatsRemoteCommandAction(action: string): action is MachineStatsRemoteCommandAction {
  return (MACHINE_STATS_REMOTE_COMMAND_ACTIONS as readonly string[]).includes(action);
}

const READ_POLICY = {
  viewerAllowed: true,
  controllerAllowed: true,
  queueable: false,
} as const;

/**
 * Closing an app is the person's own act (`ADE_ACTION_USER_ONLY` on the action),
 * so only a controlling device (the person's phone or browser, behind its
 * confirmation) may send it; a desktop viewer may not. Never queued: a Close
 * replayed after a reconnect could hit a different process.
 */
const STOP_POLICY = {
  viewerAllowed: false,
  controllerAllowed: true,
  queueable: false,
} as const;

export function machineStatsRemoteCommandDescriptors(): SyncRemoteCommandDescriptor[] {
  return MACHINE_STATS_REMOTE_COMMAND_ACTIONS.map((action) => ({
    action,
    scope: "runtime" as const,
    policy: action === "machine_stats.stopProcessGroup" ? { ...STOP_POLICY } : { ...READ_POLICY },
  }));
}

export async function runMachineStatsRemoteCommand(
  action: MachineStatsRemoteCommandAction,
  payload: Record<string, unknown>,
  logger?: Logger,
): Promise<unknown> {
  if (action === "machine_stats.get") {
    return await machineStatsReader({ logger }).get();
  }
  if (action === "machine_stats.getMemoryPressure") {
    return await memoryPressureReader().get();
  }
  if (action === "machine_stats.listMemoryHogs") {
    return await readMemoryHogs({
      limit: typeof payload.limit === "number" && Number.isFinite(payload.limit) ? payload.limit : undefined,
    });
  }
  return await stopProcessGroup(payload, {
    readPressure: (options) => memoryPressureReader().get(options),
    logger,
  });
}
