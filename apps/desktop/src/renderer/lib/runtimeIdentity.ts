import type { LocalRuntimeStatus, OpenProjectBinding, RemoteRuntimeConnectionSnapshot } from "../../shared/types";

/**
 * Calls `onChange` when the local brain behind this window may be a different
 * one: its connection state changed, or a new process answered.
 *
 * `onRuntimeStatusChanged` also fires as a periodic health heartbeat with the
 * same state and pid. A listener that re-publishes or re-reads on a reconnect
 * must not treat every heartbeat as one.
 */
export function subscribeRuntimeIdentityChanges(onChange: (status: LocalRuntimeStatus) => void): (() => void) | undefined {
  const subscribe = typeof window === "undefined" ? undefined : window.ade?.app?.onRuntimeStatusChanged;
  if (typeof subscribe !== "function") return undefined;
  let lastIdentity: string | null = null;
  return subscribe((status: LocalRuntimeStatus) => {
    const identity = `${status.connectionState}:${status.pid ?? ""}`;
    if (identity === lastIdentity) return;
    lastIdentity = identity;
    onChange(status);
  });
}

/**
 * Calls `onConnected` when the machine `pin` names is connected anew: the
 * paired machine it names, or this computer's own brain. The first report
 * after subscribing counts, so a caller acts only when it lost something.
 */
export function subscribeMachineConnected(
  pin: OpenProjectBinding | null | undefined,
  onConnected: () => void,
): (() => void) | undefined {
  if (pin?.kind !== "remote") {
    return subscribeRuntimeIdentityChanges((status) => {
      if (status.connectionState === "connected") onConnected();
    });
  }
  const { targetId } = pin;
  let last: number | null = null;
  return window.ade?.remoteRuntime?.onConnectionSnapshotChanged?.((snapshot) => {
    const connection = snapshot.connections.find((entry) => entry.target.id === targetId);
    const since = connection?.state === "connected" && connection.reconnectingSinceMs == null
      ? connection.connectedAt ?? 0
      : null;
    if (since === last) return;
    last = since;
    if (since !== null) onConnected();
  });
}

/**
 * The same for paired remote brains: calls `onChange` when a remote connects,
 * drops, or reconnects (a new `connectedAt`), not on every snapshot.
 */
export function subscribeRemoteRuntimeIdentityChanges(onChange: () => void): (() => void) | undefined {
  const subscribe = typeof window === "undefined" ? undefined : window.ade?.remoteRuntime?.onConnectionSnapshotChanged;
  if (typeof subscribe !== "function") return undefined;
  let lastIdentity: string | null = null;
  return subscribe((snapshot: RemoteRuntimeConnectionSnapshot) => {
    const identity = snapshot.connections
      .map((connection) => `${connection.target.id}:${connection.state}:${connection.connectedAt ?? ""}`)
      .sort()
      .join("|");
    if (identity === lastIdentity) return;
    lastIdentity = identity;
    onChange();
  });
}
