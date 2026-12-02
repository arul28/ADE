import type {
  MachineMemoryHogs,
  MachineMemoryPressure,
  MachineStats,
  StopProcessGroupArgs,
  StopProcessGroupResult,
} from "../../../shared/types/machineStats";
import { BRAND } from "../../../shared/brand";
import type { AdapterInfra } from "./types";
import { WebRuntimePinUnroutableError, type RuntimePinArg } from "./runtimePinGuard";

/**
 * `window.ade.machineStats` for the hosted web client.
 *
 * `machine_stats.*` is machine-scoped (no project required, `shared/machineScope.ts`).
 * The federated proxy routes any pinned call to the adapter of `pin.targetId`;
 * this guard only refuses a `local` pin or a mismatched machine, without
 * requiring a matching project id so a machine-only pin from Settings › Machines
 * reaches its brain directly.
 */
export function createMachineStatsNamespace(infra: AdapterInfra): NonNullable<Window["ade"]["machineStats"]> {
  const { client, commands } = infra;

  const assertMachinePinRoutable = (operation: string, pin: RuntimePinArg): void => {
    if (pin == null) return;
    if (pin.kind === "local") {
      throw new WebRuntimePinUnroutableError(`This machine can't be reached directly from ${BRAND.NAME} Web.`);
    }
    const envId = client.getStatus().selectedEnvId;
    if (envId && pin.targetId === envId) return;
    throw new WebRuntimePinUnroutableError(
      `${BRAND.NAME} Web sent ${operation} for ${pin.key || "an unknown binding"} to another machine's connection;`
      + " it was not run.",
    );
  };

  return {
    get: async (pin?: RuntimePinArg): Promise<MachineStats | null> => {
      assertMachinePinRoutable("machineStats.get", pin);
      return commands.call<MachineStats | null>(
        "machine_stats.get",
        {},
        { fallback: null, requireProject: false },
      );
    },
    getMemoryPressure: async (pin?: RuntimePinArg): Promise<MachineMemoryPressure | null> => {
      assertMachinePinRoutable("machineStats.getMemoryPressure", pin);
      return commands.call<MachineMemoryPressure | null>(
        "machine_stats.getMemoryPressure",
        {},
        { fallback: null, requireProject: false },
      );
    },
    listMemoryHogs: async (args?: { limit?: number }, pin?: RuntimePinArg): Promise<MachineMemoryHogs> => {
      assertMachinePinRoutable("machineStats.listMemoryHogs", pin);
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
      assertMachinePinRoutable("machineStats.stopProcessGroup", pin);
      return commands.call<StopProcessGroupResult>(
        "machine_stats.stopProcessGroup",
        { ...args },
        { idempotent: false, authoritative: true, requireProject: false },
      );
    },
  };
}
