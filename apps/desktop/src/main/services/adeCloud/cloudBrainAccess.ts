/**
 * ADE Cloud as a brain reaches it: the account's access and waking a box for
 * use. No Electron, so `ade serve` and the brain's `cloud` actions share it
 * with the desktop's own copy of the same rules.
 */

import { AdeExpectedError } from "../../../shared/expectedError";
import type { AdeAccountMachine } from "../../../shared/types/account";
import type { CloudProvider } from "./cloudProvider";
import { getCloudProvider, watchCloudAccessForSkills, type CloudAccessDeps } from "./cloudAccess";
import { cloudInstanceForMachine, wakeCloudMachineForUse } from "./cloudSleep";

/** How long a call waits on the account's computers to tell "asleep" from "offline". */
const ASLEEP_READ_TIMEOUT_MS = 5_000;

export function createCloudBrainAccess(credentials: CloudAccessDeps) {
  // The brain owns this account here, so its chats' skill listings follow it.
  watchCloudAccessForSkills(credentials);
  const client = (): Promise<CloudProvider | null> => getCloudProvider(credentials);
  return {
    credentials,
    client,
    /**
     * Wakes the cloud box behind an account machine a call names. False for
     * any other machine, or with no access to ADE Cloud; throws when out of hours.
     */
    async wakeForUse(machine: Pick<AdeAccountMachine, "machineKey" | "name">): Promise<boolean> {
      const cloud = await client().catch(() => null);
      if (!cloud) return false;
      // A `--machine` call's start: the server logs it as the call's, not as the person's own Start.
      const result = await wakeCloudMachineForUse(cloud, { machineKey: machine.machineKey, hostname: machine.name }, { logger: credentials.logger, cause: "machine_call" });
      // The server's sentence for any refusal (hours, a block, too many awake): an answer, not a failure.
      if (result.state === "refused") throw Object.assign(new AdeExpectedError(result.message, "user"), { code: result.code ?? null });
      return result.state === "woken";
    },
    /**
     * Whether the cloud computer behind an account machine is at rest (asleep
     * or stopped), from one bounded read of the account's computers: no wake.
     * Null for any other machine, or when that can't be read.
     */
    async asleep(machine: Pick<AdeAccountMachine, "machineKey" | "name">): Promise<boolean | null> {
      const cloud = await client().catch(() => null);
      if (!cloud) return null;
      const instances = await Promise.race([
        cloud.listInstances().catch(() => null),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), ASLEEP_READ_TIMEOUT_MS).unref?.()),
      ]);
      const instance = instances ? cloudInstanceForMachine(instances, machine.machineKey, machine.name) : null;
      return instance ? instance.status !== "running" : null;
    },
  };
}

export type CloudBrainAccess = ReturnType<typeof createCloudBrainAccess>;
