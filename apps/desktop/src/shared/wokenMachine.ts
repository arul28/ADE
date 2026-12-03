import type { CloudInstance } from "../../../account-directory/src/cloud/contract";
import { BRAND } from "./brand";
import { isCloudMacInstanceId } from "./cloudMac";

/**
 * How long a woken machine gets to come back online. Main's connect waits this
 * long for the woken machine's link (`remoteConnectionService.ts`); a surface
 * that woke a machine waits the same for it to read online, then says so.
 * A DAEX Cloud Linux computer's DAEX can take minutes to answer after the
 * provider says it runs: 45 s and 190 s measured (2026-12-01/02). After hours
 * asleep the provider can rebuild the computer and boot it fresh, which took
 * 14 minutes once (2026-12-03): a surface then waits again
 * (`connectMachine`), it doesn't say the computer is out of reach.
 */
export const WOKEN_MACHINE_CONNECT_WAIT_MS = 6 * 60_000;

/**
 * Ends every "it was started and hasn't answered yet" message, so a surface
 * that words a failed wake can tell this one from a refusal.
 */
export const WOKEN_MACHINE_STILL_STARTING = "It may still be starting: after a long sleep that can take several minutes. Try again in a minute.";

/**
 * The same wait for a DAEX Cloud Mac: NoMac's session, its boot job and the
 * brain's start take minutes, not seconds.
 */
export const WOKEN_MAC_CONNECT_WAIT_MS = 6 * 60_000;

/**
 * The wait a woken machine gets by its kind (`mac`: a DAEX Cloud Mac), the
 * one place a surface that woke it reads it from.
 */
export function wokenMachineConnectWaitMs(mac: boolean): number {
  return mac ? WOKEN_MAC_CONNECT_WAIT_MS : WOKEN_MACHINE_CONNECT_WAIT_MS;
}

/**
 * Whether a cloud computer is on its way up, so a connect waits for it: the
 * provider starts it, or says it runs for less time than its DAEX may need.
 */
export function cloudComputerComingUp(
  computer: Pick<CloudInstance, "id" | "status" | "awakeSince">,
  now: number = Date.now(),
): boolean {
  if (computer.status === "starting" || computer.status === "waking") return true;
  return computer.status === "running" && computer.awakeSince != null
    && now - computer.awakeSince < wokenMachineConnectWaitMs(isCloudMacInstanceId(computer.id));
}

/** A cloud computer's start (or other lifecycle) request: it answers once the computer reached its new state. */
export const CLOUD_LIFECYCLE_REQUEST_MS = 3 * 60_000;
/** How long a wake retries through the provider's "still changing state" answers before its last start request. */
export const CLOUD_WAKE_RETRY_MS = 15_000;
/** A wake's start, end to end: its retries through "still changing state", then its last start request. */
export const CLOUD_WAKE_START_MS = CLOUD_WAKE_RETRY_MS + CLOUD_LIFECYCLE_REQUEST_MS;
/** `ade cloud push-work` (the push, or its check) on the computer: 3 minutes plus the minute the git warm-up may take. */
export const CLOUD_PUSH_WORK_COMMAND_MS = 4 * 60_000;
/** The reads around a command, its answer and the reply to the app. */
const CLOUD_COMMAND_REPLY_MS = 60_000;
/**
 * One push-work run on a computer that may be resting, end to end: the wake
 * (its retries, then one start request), a Mac's start (`waitForStartedMac`),
 * the command and the reply. Every wait above a push or a check derives from
 * this one sum (the IPC waits in `ipcTimeouts.ts`).
 */
export const CLOUD_WOKEN_PUSH_WORK_MS = CLOUD_WAKE_START_MS + WOKEN_MAC_CONNECT_WAIT_MS + CLOUD_PUSH_WORK_COMMAND_MS + CLOUD_COMMAND_REPLY_MS;

/**
 * What a wake for use started: a computer (true), a DAEX Cloud Mac
 * (`{ mac: true }`, which waits `WOKEN_MAC_CONNECT_WAIT_MS`), or nothing (false).
 */
export type WokeForUse = boolean | { mac: true };

/** How often a command waiting on a Mac's start reads it again. */
const MAC_RUNNING_POLL_MS = 5_000;

/**
 * After a wake for a command (push the work, check it): a Mac runs a command
 * only once it reads `running`, and the server never starts a Mac for a
 * command, so the caller waits for it here, up to `WOKEN_MAC_CONNECT_WAIT_MS`.
 * Any other computer (told by its id, with no read) answers at once: its
 * command waits on the computer itself. Only a start that failed ends the
 * wait early; a read that fails, or a state from before this start (still
 * `stopped` a moment after it), is read again. Throws the true sentence
 * (nothing ran) when the Mac doesn't come up in time or its start failed;
 * when no read answered in all that time, it says the Mac's state couldn't
 * be read, never that it is still starting.
 */
export async function waitForStartedMac(
  instanceId: string,
  read: () => Promise<Pick<CloudInstance, "status" | "mac">>,
  deps: { now?: () => number; sleep?: (ms: number) => Promise<void> } = {},
): Promise<void> {
  if (!isCloudMacInstanceId(instanceId)) return;
  const now = deps.now ?? (() => Date.now());
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const deadline = now() + WOKEN_MAC_CONNECT_WAIT_MS;
  const minutes = Math.round(WOKEN_MAC_CONNECT_WAIT_MS / 60_000);
  let everRead = false;
  for (;;) {
    const instance = await Promise.resolve().then(read).catch(() => null);
    if (instance) everRead = true;
    if (instance?.status === "running") return;
    if (instance?.mac?.startFailed) {
      throw new Error(`The Mac didn't start, so nothing was run.${instance.mac.message ? ` ${instance.mac.message}` : ""}`);
    }
    if (now() >= deadline) {
      if (!everRead) {
        throw new Error(`${BRAND.NAME} started the Mac, but couldn't read its state for ${minutes} minutes, so nothing was run. Check the Mac in ${BRAND.CLOUD_NAME}, then try again.`);
      }
      throw new Error(`${BRAND.NAME} started the Mac, but it didn't finish starting within ${minutes} minutes, so nothing was run. It is still starting: try again in a minute.`);
    }
    await sleep(MAC_RUNNING_POLL_MS);
  }
}
