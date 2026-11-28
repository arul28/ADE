import type { RemoteRuntimeConnectionStatus } from "./types/remoteRuntime";

/**
 * What phase a connection to another machine is in: the one rule every
 * surface reads (the Work list, Lanes, the cross-machine union, the draft's
 * "Run on" default), instead of each deciding from the status fields itself.
 *
 * - `live`: connected, nothing held.
 * - `held`: the link was declared down and is being redialled, but main still
 *   shows it as connected and holds the calls for the redial
 *   (`reconnectingSinceMs`, set only once the link is declared down, never on
 *   a slow reply).
 * - `redialing`: the link was live, dropped, and this app is dialling it again
 *   on its own (`recovery: "reconnecting"`, while `connecting` or `error`).
 * - `offline`: anything else. A first connect (a machine not yet connected in
 *   this session, `connecting` with no recovery) is not reconnecting: there
 *   was no live link, so there are no rows to keep. Nor is a connect the
 *   person asked for, a deliberate Disconnect, a machine that waits for a fix
 *   or for Reconnect, or one held by another ADE app.
 *
 * `sinceMs`: when the phase began, when the status says (`connectedAt` for
 * live, `reconnectingSinceMs` for held, `disconnectedAt` for redialing or
 * offline); null when it does not.
 *
 * `inFastRedialWindow`: held or redialing, and the drop is less than
 * `REMOTE_FAST_REDIAL_WINDOW_MS` old (false when the drop time is unknown).
 * Main keeps redialling with a backoff after that window, so `redialing`
 * itself does not end there; a surface that treats a machine as gone after
 * the fast window reads this.
 */
export type RemoteConnectionPhase = "live" | "held" | "redialing" | "offline";

export type RemoteConnectionPhaseState = {
  phase: RemoteConnectionPhase;
  sinceMs: number | null;
  inFastRedialWindow: boolean;
};

/** The status fields the phase is decided from. */
export type RemoteConnectionPhaseInput = Pick<
  RemoteRuntimeConnectionStatus,
  "state" | "connectedAt" | "reconnectingSinceMs" | "recovery" | "reconnectBlocked" | "disconnectedAt"
>;

/**
 * How long main redials a dropped link every 2 s before it backs off. Main's
 * `remoteConnectionService.ts` reads this for its own redial schedule; the
 * renderer reads it for how long a redialled machine still counts as
 * reconnecting rather than gone.
 */
export const REMOTE_FAST_REDIAL_WINDOW_MS = 3 * 60_000;

/**
 * How long a call may wait on a connection with nothing arriving before main
 * checks that the link is still alive (`remoteLinkLiveness.ts`). A list that
 * waits on a machine says it is reconnecting from then on, instead of showing
 * nothing for the about 22 s the check takes to declare the link down.
 */
export const REMOTE_PENDING_SILENCE_CHECK_MS = 8_000;

const OFFLINE: RemoteConnectionPhaseState = { phase: "offline", sinceMs: null, inFastRedialWindow: false };

function finiteOrNull(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function connectionPhase(
  status: RemoteConnectionPhaseInput | null | undefined,
  nowMs: number,
): RemoteConnectionPhaseState {
  if (!status) return OFFLINE;
  const inWindow = (sinceMs: number | null) => sinceMs != null && nowMs - sinceMs < REMOTE_FAST_REDIAL_WINDOW_MS;
  if (status.state === "connected") {
    const heldSince = finiteOrNull(status.reconnectingSinceMs);
    if (heldSince != null) return { phase: "held", sinceMs: heldSince, inFastRedialWindow: inWindow(heldSince) };
    return { phase: "live", sinceMs: finiteOrNull(status.connectedAt), inFastRedialWindow: false };
  }
  const droppedAt = finiteOrNull(status.disconnectedAt);
  if (
    status.reconnectBlocked !== "disconnected"
    && (status.state === "connecting" || status.state === "error")
    && status.recovery === "reconnecting"
  ) {
    return { phase: "redialing", sinceMs: droppedAt, inFastRedialWindow: inWindow(droppedAt) };
  }
  return { phase: "offline", sinceMs: droppedAt, inFastRedialWindow: false };
}

/**
 * Whether the status is still the one live connection marked `connectedAt`
 * (`String(status.connectedAt)` when it was seen): live (not held), and not
 * replaced by a new connection since. A reconnect gives a new mark, so a fact
 * that holds only for one connection (events heard on it, a read clock) stops
 * counting the moment the link drops or comes back.
 */
export function isSameLiveConnection(
  status: RemoteConnectionPhaseInput | null | undefined,
  connectedAt: string,
): boolean {
  if (!status || connectionPhase(status, 0).phase !== "live") return false;
  return String(status.connectedAt ?? "") === connectedAt;
}
