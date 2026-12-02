import type {
  MachineMemoryHogs,
  MachineMemoryPressure,
  MachineStats,
  StopProcessGroupArgs,
  StopProcessGroupResult,
} from "../../../shared/types/machineStats";
import type { AdapterInfra } from "./types";
import { assertWebMachinePinRoutable, type RuntimePinArg } from "./runtimePinGuard";

/**
 * `window.ade.machineStats` for the hosted web client.
 *
 * `machine_stats.*` is machine-scoped (no project required, `shared/machineScope.ts`).
 * The federated proxy routes any pinned call to the adapter of `pin.targetId`;
 * `assertWebMachinePinRoutable` only refuses a `local` pin or a mismatched
 * machine, without requiring a matching project id, so a machine-only pin from
 * Settings › Machines reaches its brain directly.
 */
export function createMachineStatsNamespace(infra: AdapterInfra): NonNullable<Window["ade"]["machineStats"]> {
  const { client, commands } = infra;

  return {
    get: async (pin?: RuntimePinArg): Promise<MachineStats | null> => {
      assertWebMachinePinRoutable("machineStats.get", pin, client);
      return commands.call<MachineStats | null>(
        "machine_stats.get",
        {},
        { fallback: null, requireProject: false },
      );
    },
    getMemoryPressure: async (pin?: RuntimePinArg): Promise<MachineMemoryPressure | null> => {
      assertWebMachinePinRoutable("machineStats.getMemoryPressure", pin, client);
      return commands.call<MachineMemoryPressure | null>(
        "machine_stats.getMemoryPressure",
        {},
        { fallback: null, requireProject: false },
      );
    },
    listMemoryHogs: async (args?: { limit?: number }, pin?: RuntimePinArg): Promise<MachineMemoryHogs> => {
      assertWebMachinePinRoutable("machineStats.listMemoryHogs", pin, client);
      return commands.call<MachineMemoryHogs>(
        "machine_stats.listMemoryHogs",
        args ? { ...args } : {},
        {
          fallback: () => {
            throw new Error("Could not read process memory usage from this machine.");
          },
          authoritative: true,
          requireProject: false,
        },
      );
    },
    stopProcessGroup: async (args: StopProcessGroupArgs, pin?: RuntimePinArg): Promise<StopProcessGroupResult> => {
      assertWebMachinePinRoutable("machineStats.stopProcessGroup", pin, client);
      return commands.call<StopProcessGroupResult>(
        "machine_stats.stopProcessGroup",
        { ...args },
        { idempotent: false, authoritative: true, requireProject: false },
      );
    },
  };
}
