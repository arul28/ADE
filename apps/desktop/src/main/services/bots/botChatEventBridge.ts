/**
 * DAEX Scouts: one scout's chat events, pushed from its HOME's brain to the
 * window that has its page open (`window.ade.bots.onChatEvent`).
 *
 * - The home is named by the window (`BotMachineTarget`), the way
 *   `bots.call` names it (`botCallRouter.ts`): this computer's brain, or a
 *   saved machine's brain that is connected now. Never the window's project
 *   binding.
 * - A machine-level stream on that brain (`bots.subscribeChatEvents {botId}`,
 *   W2's `botChatEventRpc.ts`), one per window subscription, stopped when the
 *   window unsubscribes, closes or reloads.
 * - No push is `{ state: "unsupported" }`, never an error: a DAEX Cloud home
 *   that is not connected (a screen reads it from the account and does not
 *   subscribe), one of the person's computers that is off, or a home whose
 *   DAEX is older than the push. The window then keeps its backed-off read of
 *   the scout's event buffer.
 * - Events go to that window only, on `IPC.botsChatEvent` as
 *   `(subscriptionId, payload)`; `payload` null says the stream ended (the
 *   connection dropped): the window falls back to its read and subscribes
 *   again next time the page opens.
 */

import { THIS_MACHINE_ID } from "../../../shared/machineIdentity";
import { sameMachineKey } from "../../../shared/machineAddress";
import { isPeerMissingMethodMessage } from "../../../shared/sentry/expectedFailure";
import { IPC } from "../../../shared/ipc";
import { isBotId, type BotChatEventSubscribeResult, type BotMachineTarget } from "../../../shared/types/bots";
import type { MachineEventRequest } from "./machineEventSubscription";

export const BOTS_SUBSCRIBE_CHAT_EVENTS_METHOD = "bots.subscribeChatEvents";
export const BOTS_UNSUBSCRIBE_CHAT_EVENTS_METHOD = "bots.unsubscribeChatEvents";

type Subscribe = (request: MachineEventRequest, onEvent: (payload: Record<string, unknown>) => void, onEnded: () => void) => Promise<() => void>;

/** The window that asked: where its events go, and its end. */
export type BotChatEventOwner = {
  id: number;
  send(channel: string, ...args: unknown[]): void;
  isDestroyed(): boolean;
  once(event: "destroyed", listener: () => void): void;
  /** A reload (`did-navigate`) or a crashed page drops that page's streams; the new page subscribes again. */
  on?(event: "did-navigate" | "render-process-gone", listener: () => void): void;
};

export type BotChatEventBridgeDeps = {
  localMachineKey: () => string | null;
  /** This computer's brain (`LocalRuntimeConnectionPool.subscribeMachineEvents`); null with no brain. */
  subscribeLocal: Subscribe | null;
  /** The saved connection for a target id or an account machine key, or null. */
  savedTargetId: (machineId: string) => string | null;
  isConnected: (targetId: string) => boolean;
  /** A saved machine's brain (`RemoteConnectionService.subscribeMachineEvents`). */
  subscribeRemote: (targetId: string, request: MachineEventRequest, onEvent: (payload: Record<string, unknown>) => void, onEnded: () => void) => Promise<() => void>;
  logger?: { info(event: string, data?: Record<string, unknown>): void; warn(event: string, data?: Record<string, unknown>): void } | null;
};

export function createBotChatEventBridge(deps: BotChatEventBridgeDeps) {
  const logger = deps.logger ?? null;
  let nextId = 0;
  const live = new Map<string, { ownerId: number; stop: (() => void) | null; stopped: boolean }>();
  const watchedOwners = new Set<number>();

  const stopOne = (subscriptionId: string) => {
    const entry = live.get(subscriptionId);
    if (!entry) return;
    live.delete(subscriptionId);
    entry.stopped = true;
    entry.stop?.();
  };

  const watchOwner = (owner: BotChatEventOwner) => {
    if (watchedOwners.has(owner.id)) return;
    watchedOwners.add(owner.id);
    const dropPage = () => {
      for (const [id, entry] of [...live]) if (entry.ownerId === owner.id) stopOne(id);
    };
    owner.on?.("did-navigate", dropPage);
    owner.on?.("render-process-gone", dropPage);
    owner.once("destroyed", () => {
      watchedOwners.delete(owner.id);
      dropPage();
    });
  };

  /** Where the push comes from, or null when there is none to have. */
  const sourceFor = (target: Partial<BotMachineTarget>): Subscribe | null => {
    const machineId = typeof target.machineId === "string" ? target.machineId.trim() : "";
    if (!machineId) return null;
    if (machineId === THIS_MACHINE_ID || sameMachineKey(deps.localMachineKey(), machineId)) return deps.subscribeLocal;
    const targetId = deps.savedTargetId(machineId);
    // Not connected: a resting cloud computer is never woken for a push; an own computer that is off has none.
    if (!targetId || !deps.isConnected(targetId)) return null;
    return (request, onEvent, onEnded) => deps.subscribeRemote(targetId, request, onEvent, onEnded);
  };

  return {
    async subscribe(owner: BotChatEventOwner, rawBotId: unknown, rawTarget: unknown): Promise<BotChatEventSubscribeResult> {
      if (!isBotId(rawBotId)) return { state: "unsupported", reason: "invalid" };
      const target = (rawTarget && typeof rawTarget === "object" ? rawTarget : {}) as Partial<BotMachineTarget>;
      const source = sourceFor(target);
      if (!source) return { state: "unsupported", reason: "not_connected" };
      const subscriptionId = `bot-chat-${++nextId}`;
      const entry = { ownerId: owner.id, stop: null as (() => void) | null, stopped: false };
      live.set(subscriptionId, entry);
      watchOwner(owner);
      const deliver = (payload: Record<string, unknown> | null) => {
        if (entry.stopped || owner.isDestroyed()) return;
        try {
          owner.send(IPC.botsChatEvent, subscriptionId, payload);
        } catch {
          // A window closing mid-send: its `destroyed` stops the stream.
        }
      };
      try {
        const stop = await source(
          { subscribeMethod: BOTS_SUBSCRIBE_CHAT_EVENTS_METHOD, unsubscribeMethod: BOTS_UNSUBSCRIBE_CHAT_EVENTS_METHOD, params: { botId: rawBotId } },
          (payload) => deliver(payload),
          () => {
            if (entry.stopped) return;
            live.delete(subscriptionId);
            entry.stopped = true;
            try { if (!owner.isDestroyed()) owner.send(IPC.botsChatEvent, subscriptionId, null); } catch { /* closing */ }
          },
        );
        if (entry.stopped) {
          // Unsubscribed (or the window closed) while the subscribe was in flight.
          stop();
          return { state: "unsupported", reason: "closed" };
        }
        entry.stop = stop;
        return { state: "live", subscriptionId };
      } catch (error) {
        live.delete(subscriptionId);
        entry.stopped = true;
        const message = error instanceof Error ? error.message : String(error);
        const older = isPeerMissingMethodMessage(message) || /aren't available on this runtime|unknown method|method not found/i.test(message);
        if (older) logger?.info("bots.chat_push_unsupported", { message });
        else logger?.warn("bots.chat_push_failed", { message });
        return { state: "unsupported", reason: older ? "older_home" : "failed" };
      }
    },
    unsubscribe(subscriptionId: unknown): void {
      if (typeof subscriptionId === "string") stopOne(subscriptionId);
    },
    dispose(): void {
      for (const id of [...live.keys()]) stopOne(id);
    },
  };
}

export type BotChatEventBridge = ReturnType<typeof createBotChatEventBridge>;

/** The IPC handlers, for the place that owns the brain connections (`runtimeBridge.ts`). */
export function registerBotChatEventIpc(
  handle: (channel: string, listener: (event: { sender: BotChatEventOwner }, ...args: unknown[]) => unknown) => void,
  bridge: BotChatEventBridge,
): void {
  handle(IPC.botsChatSubscribe, async (event, botId, target) => await bridge.subscribe(event.sender, botId, target));
  handle(IPC.botsChatUnsubscribe, async (_event, subscriptionId) => {
    bridge.unsubscribe(subscriptionId);
    return true;
  });
}
