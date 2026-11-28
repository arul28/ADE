import type { RemoteRuntimeConnectionStatus } from "../../shared/types/remoteRuntime";

/**
 * How long one read of another machine may take, so a wedged machine never
 * holds a list. Its own module so the cross-machine union and
 * `projectMachines.ts` (which imports the union) share it without an import
 * cycle; `projectMachines.ts` re-exports it.
 */

/** Upper bound on one machine's read. */
export const MACHINE_READ_TIMEOUT_MS = 8_000;

/**
 * The same read over a link in slow-connection mode (`shared/slowLinkMode.ts`):
 * as long as the main process gives a remote read (REMOTE_ACTION_RPC_TIMEOUT_MS,
 * 25 s), so an answer the link is still carrying is not thrown away at 8 s while
 * main keeps waiting for it.
 */
const SLOW_LINK_MACHINE_READ_TIMEOUT_MS = 25_000;

/**
 * Whether the connection is in slow-connection mode while it carries calls:
 * connected (live or held for a redial) with the mode on. A link that is not
 * connected answers no read in 25 s: main fails the call, or holds it for a
 * redial that a list must not wait out.
 */
export function connectionLinkSlow(connection: Pick<RemoteRuntimeConnectionStatus, "state" | "slowLink"> | null | undefined): boolean {
  return connection?.state === "connected" && connection.slowLink?.active === true;
}

/** How long a read on this connection's machine may take: longer while its link is slow. */
export function machineReadTimeoutForConnection(
  connection: Pick<RemoteRuntimeConnectionStatus, "state" | "slowLink"> | null | undefined,
): number {
  return connectionLinkSlow(connection) ? SLOW_LINK_MACHINE_READ_TIMEOUT_MS : MACHINE_READ_TIMEOUT_MS;
}
