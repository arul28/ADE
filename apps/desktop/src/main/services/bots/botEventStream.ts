/**
 * DAEX Scouts (`bot` in code): this computer's brain's scout events, pushed to
 * every window on `IPC.botsEvent`.
 *
 * One machine-level subscription (`bots.subscribeEvents`, no project) to THIS
 * computer's brain carries the registry changes (`{ kind: "registry" }`, from
 * any machine: the brain hears the account's settings) and the status of every
 * scout this brain hosts. Scouts homed on another machine write their status
 * to the account, which this brain hears as a registry change, so no stream
 * goes to another machine's brain.
 *
 * - Subscribes while the brain is connected, and again on each new connection
 *   (a brain restart, a dropped socket): the pool reports it. There is no
 *   timer and no reconnect of its own; the pool reconnects when anything next
 *   needs the brain, as it always has.
 * - The brain keeps no replay, so every (re)subscribe sends one
 *   `{ kind: "registry" }`: screens read again what they may have missed.
 * - A brain without the method (an older one) leaves it silent until the
 *   next connection; windows then keep the account settings notice they had.
 * - `dispose` (quit) unsubscribes and stops listening.
 */

import { getErrorMessage } from "../shared/utils";
import { isPeerMissingMethodMessage } from "../../../shared/sentry/expectedFailure";
import { isBotId, type BotEvent } from "../../../shared/types/bots";

export const BOTS_SUBSCRIBE_EVENTS_METHOD = "bots.subscribeEvents";
export const BOTS_UNSUBSCRIBE_EVENTS_METHOD = "bots.unsubscribeEvents";

/** What the stream needs of the local pool (`LocalRuntimeConnectionPool`). */
export type BotEventStreamSource = {
  onConnected(listener: () => void): () => void;
  hasLiveConnection(): boolean;
  subscribeMachineEvents(
    request: { subscribeMethod: string; unsubscribeMethod: string; params?: Record<string, unknown> },
    onEvent: (payload: Record<string, unknown>) => void,
    onEnded: () => void,
  ): Promise<() => void>;
};

export type BotEventStreamDeps = {
  /**
   * Every window: an event (null for a change of state only) and whether the
   * stream is live. While it is, windows drop the account settings notice
   * they otherwise read the registry again on, so each change arrives once.
   */
  broadcast(event: BotEvent | null, live: boolean): void;
  logger?: { info(event: string, data?: Record<string, unknown>): void; warn(event: string, data?: Record<string, unknown>): void } | null;
};

export type BotEventStream = {
  /** True while the brain's stream is subscribed. */
  isLive(): boolean;
  dispose(): void;
};

/** A brain payload as a `BotEvent`, or null for anything else. */
export function readBotEventPayload(payload: Record<string, unknown>): BotEvent | null {
  if (payload.kind === "registry") return { kind: "registry" };
  if (payload.kind !== "status" || !isBotId(payload.botId)) return null;
  const status = payload.status;
  if (!status || typeof status !== "object" || Array.isArray(status)) return null;
  if ((status as { v?: unknown }).v !== 1) return null;
  return { kind: "status", botId: payload.botId, status: status as Extract<BotEvent, { kind: "status" }>["status"] };
}

export function startBotEventStream(source: BotEventStreamSource, deps: BotEventStreamDeps): BotEventStream {
  const logger = deps.logger ?? null;
  let disposed = false;
  let close: (() => void) | null = null;
  let attempt = false;
  /** Bumped on each new connection: a subscribe made on an older one is redone. */
  let connectionGeneration = 0;

  const subscribe = (): void => {
    if (disposed || close || attempt) return;
    attempt = true;
    const generation = connectionGeneration;
    let mine: (() => void) | null = null;
    source.subscribeMachineEvents(
      { subscribeMethod: BOTS_SUBSCRIBE_EVENTS_METHOD, unsubscribeMethod: BOTS_UNSUBSCRIBE_EVENTS_METHOD },
      (payload) => {
        const event = readBotEventPayload(payload);
        if (event && !disposed && close === mine) deps.broadcast(event, true);
      },
      () => {
        // The connection dropped. The next connection subscribes again.
        if (close !== mine) return;
        close = null;
        logger?.info("bots.events_stream_ended");
        if (!disposed) deps.broadcast(null, false);
      },
    ).then((stop) => {
      attempt = false;
      if (disposed) {
        stop();
        return;
      }
      if (generation !== connectionGeneration) {
        // Made on a connection the pool has since replaced.
        stop();
        subscribe();
        return;
      }
      mine = stop;
      close = stop;
      logger?.info("bots.events_stream_started", { generation });
      // No replay: screens read again what they may have missed.
      deps.broadcast({ kind: "registry" }, true);
    }, (error: unknown) => {
      attempt = false;
      const message = getErrorMessage(error);
      if (isPeerMissingMethodMessage(message) || /aren't available on this runtime/i.test(message)) {
        logger?.info("bots.events_stream_unsupported", { message });
      } else {
        logger?.warn("bots.events_stream_failed", { message });
      }
      // A connection that came while this one failed gets its own try.
      if (generation !== connectionGeneration && source.hasLiveConnection()) subscribe();
    });
  };

  const stopListening = source.onConnected(() => {
    connectionGeneration += 1;
    // A stream still open is on the replaced connection: stop it there.
    const stale = close;
    close = null;
    stale?.();
    subscribe();
  });
  if (source.hasLiveConnection()) subscribe();

  return {
    isLive: () => close != null,
    dispose: () => {
      if (disposed) return;
      disposed = true;
      stopListening();
      const stop = close;
      close = null;
      stop?.();
    },
  };
}
