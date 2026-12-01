import type { QuickPromptHostAnswer, QuickPromptHostRequest } from "../../../shared/quickPrompt";

/**
 * Main's half of "the project window sends for the box".
 *
 * The box has no project and no machine of its own, so main hands each of its
 * requests to one project window (the host), by id, and waits for that
 * window's answer. Every request ends: with the host's answer, with
 * `window-closed` the moment that window goes away, or with `timed-out`. A
 * box is never left waiting on a window that is gone.
 *
 * Only the window a request went to may answer it, and only once.
 */

type HostRequestBody =
  | { kind: "context" }
  | Omit<Extract<QuickPromptHostRequest, { kind: "submit" }>, "requestId">
  | Omit<Extract<QuickPromptHostRequest, { kind: "open" }>, "requestId">;

/**
 * `not-delivered`: the request never reached a page (the window was already
 * gone), so nothing was done for it. `window-closed` and `timed-out` come
 * after the page had it.
 */
export type QuickPromptRelayOutcome =
  | { ok: true; answer: QuickPromptHostAnswer }
  | { ok: false; reason: "not-delivered" | "window-closed" | "timed-out" };

export type QuickPromptRelayDeps = {
  /** Send to one window's page. False when that page is gone. */
  send: (webContentsId: number, request: QuickPromptHostRequest) => boolean;
  newId: () => string;
  setTimer: (callback: () => void, ms: number) => unknown;
  clearTimer: (timer: unknown) => void;
};

type Pending = {
  hostId: number;
  kind: HostRequestBody["kind"];
  timer: unknown;
  settle: (outcome: QuickPromptRelayOutcome) => void;
};

export function createQuickPromptRelay(deps: QuickPromptRelayDeps) {
  const pending = new Map<string, Pending>();

  const finish = (requestId: string, outcome: QuickPromptRelayOutcome): boolean => {
    const entry = pending.get(requestId);
    if (!entry) return false;
    pending.delete(requestId);
    deps.clearTimer(entry.timer);
    entry.settle(outcome);
    return true;
  };

  return {
    request(hostId: number, body: HostRequestBody, timeoutMs: number): Promise<QuickPromptRelayOutcome> {
      const requestId = deps.newId();
      return new Promise<QuickPromptRelayOutcome>((resolve) => {
        const timer = deps.setTimer(() => finish(requestId, { ok: false, reason: "timed-out" }), timeoutMs);
        pending.set(requestId, { hostId, kind: body.kind, timer, settle: resolve });
        let delivered = false;
        try {
          delivered = deps.send(hostId, { ...body, requestId } as QuickPromptHostRequest);
        } catch {
          delivered = false;
        }
        if (!delivered) finish(requestId, { ok: false, reason: "not-delivered" });
      });
    },
    /** A host's answer. Ignored unless it is from the window the request went to. */
    answer(senderId: number, requestId: string, answer: QuickPromptHostAnswer): boolean {
      const entry = pending.get(requestId);
      if (!entry || entry.hostId !== senderId || entry.kind !== answer.kind) return false;
      return finish(requestId, { ok: true, answer });
    },
    /** That window closed or its page died: everything it was asked ends now. */
    hostGone(hostId: number): void {
      for (const [requestId, entry] of [...pending]) {
        if (entry.hostId === hostId) finish(requestId, { ok: false, reason: "window-closed" });
      }
    },
    dispose(): void {
      for (const requestId of [...pending.keys()]) finish(requestId, { ok: false, reason: "window-closed" });
    },
  };
}
