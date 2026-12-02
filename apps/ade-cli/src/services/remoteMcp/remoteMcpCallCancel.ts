import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Calls in progress, by connection and JSON-RPC request id, so the app's
 * `notifications/cancelled` stops its run (and frees its run slot) at once.
 * The server is stateless, so the id is the app's own: two clients sharing
 * one token may reuse an id, and a cancel that matches more than one call
 * stops none. The call's signal reaches every run and forward under it
 * through `signal()`, so no function in between has to pass it on.
 */
export function createCallCancels(warn?: (event: string, data?: Record<string, unknown>) => void) {
  const callsInFlight = new Map<string, AbortController[]>();
  const callSignal = new AsyncLocalStorage<AbortSignal>();
  const inFlightKey = (connectionId: string, requestId: string | number): string => `${connectionId}\u0000${typeof requestId}:${requestId}`;

  return {
    /** Runs one `tools/call`, cancellable by its request id while it runs. */
    async run<T>(connectionId: string, requestId: string | number, fn: () => Promise<T>): Promise<T> {
      const key = inFlightKey(connectionId, requestId);
      const controller = new AbortController();
      callsInFlight.set(key, [...(callsInFlight.get(key) ?? []), controller]);
      try {
        return await callSignal.run(controller.signal, fn);
      } finally {
        const left = (callsInFlight.get(key) ?? []).filter((entry) => entry !== controller);
        if (left.length) callsInFlight.set(key, left);
        else callsInFlight.delete(key);
      }
    },
    /** `notifications/cancelled`: stops the one call with that id, or none when the id is ambiguous. */
    cancel(connectionId: string, params: Record<string, unknown>): void {
      const requestId = params.requestId;
      if (typeof requestId !== "string" && typeof requestId !== "number") return;
      const matches = callsInFlight.get(inFlightKey(connectionId, requestId)) ?? [];
      if (matches.length !== 1) {
        if (matches.length > 1) warn?.("remote_mcp.cancel_ambiguous", { connectionId, calls: matches.length });
        return;
      }
      matches[0]!.abort();
    },
    /** The signal of the call this code runs under, if any. */
    signal: (): AbortSignal | undefined => callSignal.getStore(),
  };
}
