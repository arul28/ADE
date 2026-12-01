import type { CloudInstance } from "../../../account-directory/src/cloud/contract";
import { BRAND } from "./brand";

/**
 * How long a woken machine gets to come back online. Main's connect waits this
 * long for the woken machine's link (`remoteConnectionService.ts`); a surface
 * that woke a machine waits the same for it to read online, then says so.
 */
export const WOKEN_MACHINE_CONNECT_WAIT_MS = 45_000;

/**
 * The same wait for a DAEX Cloud Mac: NoMac's session, its boot job and the
 * brain's start take minutes, not seconds.
 */
export const WOKEN_MAC_CONNECT_WAIT_MS = 6 * 60_000;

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
 * Any other computer answers at once: its command waits on the computer
 * itself. Throws the true sentence (nothing ran) when the Mac doesn't come up
 * in time, or isn't coming up.
 */
export async function waitForStartedMac(
  read: () => Promise<Pick<CloudInstance, "status" | "os" | "mac">>,
  deps: { now?: () => number; sleep?: (ms: number) => Promise<void> } = {},
): Promise<void> {
  const now = deps.now ?? (() => Date.now());
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const deadline = now() + WOKEN_MAC_CONNECT_WAIT_MS;
  for (;;) {
    // A read that fails says nothing: the command goes ahead, and the server says if the Mac can't run it yet.
    const instance = await Promise.resolve().then(read).catch(() => null);
    if (!instance || instance.os !== "mac" || instance.status === "running") return;
    // Not coming up (its start failed, or it stopped again): waiting longer runs nothing.
    if (instance.mac && (instance.mac.startFailed || instance.mac.state === "stopped" || instance.mac.state === "stopping")) {
      throw new Error(`The Mac didn't start, so nothing was run.${instance.mac.message ? ` ${instance.mac.message}` : ""}`);
    }
    if (now() >= deadline) {
      throw new Error(`${BRAND.NAME} started the Mac, but it didn't finish starting within ${Math.round(WOKEN_MAC_CONNECT_WAIT_MS / 60_000)} minutes, so nothing was run. It is still starting: try again in a minute.`);
    }
    await sleep(MAC_RUNNING_POLL_MS);
  }
}
