import { markExpected } from "../../../shared/expectedError";
import { markFeatureFound } from "../onboarding/featureFound";
import type { IosSimulatorDevice } from "../../../shared/types/iosSimulator";

/**
 * The one place ADE turns a simulator on or off.
 *
 * A power change has side effects every path must repeat:
 *
 * - The helper's per-device session is bound to one boot. A session that
 *   outlives the boot answers every tap `ok` and moves nothing, so it is reset
 *   after a boot and before a power-off.
 * - A recording outlives a power-off and then blocks every later
 *   `record-start` on the device, so it is stopped first.
 * - The cached `simctl list` still reports the old state, so it is dropped.
 *
 * The Apple service builds one with all three. The lane-delete cascade runs
 * outside that service, with none of them, and uses
 * {@link bareSimulatorPowerOff}.
 */

type RunCommand = (
  file: string,
  args: string[],
  options?: { timeoutMs?: number },
) => Promise<{ stdout: string; stderr: string }>;

export type SimulatorPowerResetReason = "power-off" | "boot" | "delete" | "hub-power";

export type SimulatorPowerDeps = {
  run: RunCommand;
  /** `simctl bootstatus -b`, with the service's timeout and message. */
  waitForBootStatus: (device: Pick<IosSimulatorDevice, "udid" | "name">) => Promise<void>;
  /** Drop the cached `simctl list`. */
  invalidateDeviceList: () => void;
  /** Best effort and never throws. */
  resetHelperDevice: (udid: string, reason: SimulatorPowerResetReason) => Promise<void>;
  /** Best effort and never throws. */
  stopDeviceRecording: (udid: string, reason: "device-off") => Promise<void>;
};

export type SimulatorPower = {
  /**
   * Boot a device and wait until CoreSimulator says it is ready.
   *
   * A device that is already booted skips `simctl boot` and only waits on
   * `bootstatus`, which returns at once. True only when this call booted it,
   * which is also the only case that resets the helper session: a device that
   * was already up keeps the session it has.
   */
  bootDevice(device: Pick<IosSimulatorDevice, "udid" | "name" | "state">): Promise<boolean>;
  /**
   * Stop the device's recording, reset its helper session, and power it off.
   *
   * True when `simctl shutdown` ran. False when the device was already off,
   * which is the result the caller wanted. Any other `simctl` failure throws:
   * a stop that silently did nothing is not a stop.
   */
  powerOffDevice(udid: string, reason: Exclude<SimulatorPowerResetReason, "boot">): Promise<boolean>;
};

const SIMCTL_BOOT_TIMEOUT_MS = 120_000;
const SIMCTL_SHUTDOWN_TIMEOUT_MS = 60_000;

/** `simctl boot` refusing a device another caller already booted. */
const ALREADY_BOOTED = /Unable to boot device in current state|current state: Booted|already booted/i;
/**
 * `simctl boot` refusing a device that is still powering off ("Unable to boot
 * device in current state: Shutting Down"). The generic refusal above matches
 * it too, but the device is not booted: wait for it to finish, then boot.
 */
const SHUTTING_DOWN = /current state: Shutting Down/i;
const SHUTTING_DOWN_RETRY_MS = 1_000;
/** How long a boot waits for a shutdown already under way before it gives up. */
const SHUTTING_DOWN_MAX_WAIT_MS = 30_000;
/**
 * `simctl shutdown` refusing a device that is already off, or one that no
 * longer exists at all ("Invalid device: <udid>", e.g. deleted in Xcode).
 */
const ALREADY_OFF = /current state: Shutdown|Unable to shutdown device in current state|not booted|Invalid device state|Invalid device: [0-9A-F-]{36}/i;

/**
 * CoreSimulator accepting the command and then failing the boot on an I/O
 * error of its own: "An error was encountered processing the command
 * (domain=NSPOSIXErrorDomain, code=5): … failed to create an audio route
 * descriptor". The Mac's simulator service is at fault and ADE has nothing to
 * change. Every other refusal (a deleted device, a missing runtime) can be
 * ADE's doing and stays reported.
 */
const CORE_SIMULATOR_REFUSED = /An error was encountered processing the command \(domain=NSPOSIXErrorDomain, code=5\)/;

/** The lines CoreSimulator printed after its "An error was encountered" header. */
function coreSimulatorReason(message: string): string {
  const lines = message.split("\n").map((line) => line.trim()).filter(Boolean);
  const header = lines.findIndex((line) => CORE_SIMULATOR_REFUSED.test(line));
  return lines.slice(header + 1).join(" ").slice(0, 300);
}

export function createSimulatorPower(deps: SimulatorPowerDeps): SimulatorPower {
  const bootDevice = async (device: Pick<IosSimulatorDevice, "udid" | "name" | "state">): Promise<boolean> => {
    let booted = false;
    if (device.state !== "Booted") {
      const shutdownDeadline = Date.now() + SHUTTING_DOWN_MAX_WAIT_MS;
      for (;;) {
        try {
          await deps.run("xcrun", ["simctl", "boot", device.udid], { timeoutMs: SIMCTL_BOOT_TIMEOUT_MS });
          booted = true;
          break;
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          if (SHUTTING_DOWN.test(message)) {
            // Still powering off: boot again once it is off, for a bounded time.
            if (Date.now() < shutdownDeadline) {
              await new Promise((resolve) => setTimeout(resolve, SHUTTING_DOWN_RETRY_MS));
              continue;
            }
            throw markExpected(new Error(
              `${device.name} is still shutting down. Wait a moment, then try again.`,
              { cause: error },
            ), "environment");
          }
          if (ALREADY_BOOTED.test(message)) {
            // Another caller booted it first; wait on it like any booted device.
            break;
          }
          if (CORE_SIMULATOR_REFUSED.test(message)) {
            const reason = coreSimulatorReason(message);
            throw markExpected(new Error(
              `The Simulator could not start ${device.name}${reason ? `: ${reason}` : ""}. Quit Simulator, then try again. If it fails again, restart the Mac.`,
              { cause: error },
            ), "environment");
          }
          throw error;
        }
      }
    }
    await deps.waitForBootStatus(device);
    if (booted) {
      deps.invalidateDeviceList();
      await deps.resetHelperDevice(device.udid, "boot");
      markFeatureFound("ios-simulator");
    }
    return booted;
  };

  const powerOffDevice = async (
    udid: string,
    reason: Exclude<SimulatorPowerResetReason, "boot">,
  ): Promise<boolean> => {
    await deps.stopDeviceRecording(udid, "device-off");
    // After the recording is finished (so the helper has nothing left to
    // write) and before the power goes.
    await deps.resetHelperDevice(udid, reason);
    try {
      await deps.run("xcrun", ["simctl", "shutdown", udid], { timeoutMs: SIMCTL_SHUTDOWN_TIMEOUT_MS });
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!ALREADY_OFF.test(message)) throw error;
      return false;
    } finally {
      deps.invalidateDeviceList();
    }
  };

  return { bootDevice, powerOffDevice };
}

/**
 * Power-off for a host with no helper, recorder or device list: the lane-delete
 * cascade. Same `simctl shutdown` and the same already-off tolerance.
 */
export function bareSimulatorPowerOff(run: RunCommand): (udid: string) => Promise<boolean> {
  const power = createSimulatorPower({
    run,
    waitForBootStatus: async () => {},
    invalidateDeviceList: () => {},
    resetHelperDevice: async () => {},
    stopDeviceRecording: async () => {},
  });
  return (udid) => power.powerOffDevice(udid, "delete");
}

/**
 * Power a simulator off, then delete it with all its data.
 *
 * The power-off first: `simctl delete` on a booted device can leave
 * CoreSimulator holding the data directory and report success having removed
 * nothing. A failed power-off does not stop the delete; a failed delete throws.
 */
export async function deleteAppleSimulator(
  udid: string,
  deps: { run: RunCommand; powerOff: (udid: string) => Promise<unknown>; stillFree?: () => boolean },
): Promise<boolean> {
  await deps.powerOff(udid).catch(() => undefined);
  if (deps.stillFree && !deps.stillFree()) return false;
  await deps.run("xcrun", ["simctl", "delete", udid], { timeoutMs: 120_000 });
  return true;
}
