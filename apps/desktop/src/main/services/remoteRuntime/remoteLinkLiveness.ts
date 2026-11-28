/**
 * Is a link to another machine still alive? Asked by the 30 s maintenance of
 * every connected machine, with the `ping` that maintenance already sends, so
 * this adds no traffic. Also asked at once when a call waits on a link that
 * went silent (PENDING_SILENCE_CHECK_MS), and when a call times out; one check
 * per link runs at a time (`SharedLinkChecks`).
 *
 * The ping used to wait the RPC client's 10-minute default, so a link that went
 * silent without a close (the other machine asleep, a Wi-Fi switch, a NAT that
 * forgot the flow) read as connected for up to ten minutes. Now:
 *
 * - The ping waits LINK_PING_TIMEOUT_MS. 3G is 400 ms a round trip; a ping
 *   queued behind a 256 KB chat page on 400 kbps waits about 5 s.
 * - Anything that arrives while it waits (a reply, an event, a late answer to an
 *   earlier call) proves the link carries traffic: a busy link is alive even
 *   when its ping waits behind other bytes.
 * - A miss sends one more ping at once, with LINK_PING_RETRY_TIMEOUT_MS. Both
 *   together cover LINK_SILENCE_LIMIT_MS (14 s), longer than the longest
 *   event-loop stall ADE brains log (10 s on a loaded Windows PC), so a stalled
 *   brain answers inside the window and is not dropped.
 * - Only two unanswered pings with nothing received in between declare the link
 *   down, with an error the pool treats as a closed connection: the caller
 *   closes it, replay-safe reads wait for the redial and go out again, and a
 *   write in flight reports that its outcome is unknown.
 */

import { isRemoteRuntimeConnectionError, isRuntimeTransportTimeoutError } from "../../../shared/runtimeErrors";

/** The first ping's wait. */
export const LINK_PING_TIMEOUT_MS = 8_000;
/** The second ping's wait, sent at once after a first ping that got nothing back. */
export const LINK_PING_RETRY_TIMEOUT_MS = 6_000;
/** How long a link may stay silent before it is declared down. */
export const LINK_SILENCE_LIMIT_MS = LINK_PING_TIMEOUT_MS + LINK_PING_RETRY_TIMEOUT_MS;
/**
 * A call that has waited this long on a link where nothing at all arrived
 * meanwhile starts the check at once (`RuntimeRpcClient.onQuietWhileWaiting`),
 * so a view waiting on a machine that went silent learns it in about
 * PENDING_SILENCE_CHECK_MS + LINK_SILENCE_LIMIT_MS (22 s), not after its own
 * 25 s budget and a ping more. A link that answers costs one ping per
 * PENDING_SILENCE_CHECK_MS of silence while a call waits on it (a followed job,
 * a slow action); a link with replies coming costs nothing.
 */
export const PENDING_SILENCE_CHECK_MS = 8_000;

/**
 * One check per link at a time. The 30 s maintenance, a call waiting on a
 * silent link and a call that timed out all ask the same question; the second
 * asker joins the pings already out instead of sending its own. `started` says
 * whether this asker's check is the one running, so only one of them acts on
 * a link found down.
 */
export class SharedLinkChecks {
  private readonly running = new Map<string, { link: unknown; check: Promise<LinkCheck> }>();

  run(key: string, link: unknown, start: () => Promise<LinkCheck>): { check: Promise<LinkCheck>; started: boolean } {
    const current = this.running.get(key);
    if (current && current.link === link) return { check: current.check, started: false };
    const check = start().finally(() => {
      if (this.running.get(key)?.check === check) this.running.delete(key);
    });
    this.running.set(key, { link, check });
    return { check, started: true };
  }
}

export type LinkLivenessClient = {
  isClosed(): boolean;
  lastInboundAt(): number | null;
  call(method: string, params: Record<string, unknown>, options: { timeoutMs?: number }): Promise<unknown>;
};

export type LinkCheck =
  /** `reply` is the answer to a ping that came back, `rttMs` its round trip; both null when only other traffic proved the link. */
  | { alive: true; reply: unknown; rttMs: number | null; pings: number }
  | { alive: false; error: Error; pings: number };

/** The error a dead link fails with: read everywhere as a connection that closed. */
export class RemoteLinkSilentError extends Error {
  constructor(silentMs: number, cause?: unknown) {
    super(`Remote ADE service connection was interrupted: nothing arrived for ${Math.round(silentMs / 1000)}s and its pings went unanswered.`, cause === undefined ? undefined : { cause });
    this.name = "RemoteLinkSilentError";
  }
}

/**
 * Two pings at most. Any reply counts, an error reply included (an older brain
 * without `ping` answers "method not found"). A connection error is the link
 * closing: down, with that error, so the caller handles it exactly as before
 * (an over-budget channel close, say, is one it keeps). Only a timeout with
 * nothing received, twice, is a silent link.
 */
export async function checkLinkAlive(
  client: LinkLivenessClient,
  params: Record<string, unknown> = {},
  options: { timeoutMs?: number; retryTimeoutMs?: number; now?: () => number } = {},
): Promise<LinkCheck> {
  const now = options.now ?? Date.now;
  const startedAt = now();
  // Only a frame that came after the check began: the last reply before it
  // often carries the same millisecond stamp as the start.
  const inboundAtStart = client.lastInboundAt();
  const receivedSinceStart = (): boolean => {
    const at = client.lastInboundAt();
    return at != null && at !== inboundAtStart && at >= startedAt;
  };
  const waits = [options.timeoutMs ?? LINK_PING_TIMEOUT_MS, options.retryTimeoutMs ?? LINK_PING_RETRY_TIMEOUT_MS];
  let lastError: unknown = null;
  for (const [index, timeoutMs] of waits.entries()) {
    if (client.isClosed()) {
      return { alive: false, error: new RemoteLinkSilentError(now() - startedAt, lastError), pings: index };
    }
    const sentAt = now();
    try {
      const reply = await client.call("ping", params, { timeoutMs });
      return { alive: true, reply, rttMs: index === 0 ? Math.max(0, now() - sentAt) : null, pings: index + 1 };
    } catch (error) {
      lastError = error;
      if (isRemoteRuntimeConnectionError(error)) {
        return { alive: false, error: error instanceof Error ? error : new Error(String(error)), pings: index + 1 };
      }
      if (client.isClosed()) {
        return { alive: false, error: new RemoteLinkSilentError(now() - startedAt, error), pings: index + 1 };
      }
      // An answer that is not a timeout is an answer: the other end is there.
      if (!isRuntimeTransportTimeoutError(error)) return { alive: true, reply: null, rttMs: null, pings: index + 1 };
      // Bytes came in while the ping waited behind them: a busy link, not a dead one.
      if (receivedSinceStart()) return { alive: true, reply: null, rttMs: null, pings: index + 1 };
    }
  }
  return { alive: false, error: new RemoteLinkSilentError(now() - startedAt, lastError), pings: waits.length };
}
