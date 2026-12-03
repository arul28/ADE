/**
 * DAEX Scouts (`bot` in code): where one `bots.call` goes.
 *
 * A scout's chat and memory live on its home only (CLAUDE.md, "Built for
 * remote machines"), so every call names that machine (`BotMachineTarget`)
 * and goes there and nowhere else:
 *
 * - `THIS_MACHINE_ID`, or this computer's own account machine key: the local
 *   brain.
 * - A saved connection (by its target id, or by the machine's account key):
 *   that machine's brain over `callMachineMethod`.
 * - A DAEX Cloud home (`cloudInstanceId` set) that is not connected: a send of
 *   plain text goes to the account's queue (the server keeps it and wakes the
 *   computer, which sends it); anything else wakes the computer and waits for
 *   it, then goes there. A cloud home is never "offline" (owner decision 5).
 * - One of the person's own computers that does not answer: "<name> is
 *   offline", never a call somewhere else.
 *
 * A missing target, or one this computer knows nothing about, is an error
 * with a plain sentence. There is no fallback to the window's machine: the
 * window's project binding is not even an input here.
 */

import { BRAND } from "../../../shared/brand";
import { AdeExpectedError } from "../../../shared/expectedError";
import { sameMachineKey } from "../../../shared/machineAddress";
import { THIS_MACHINE_ID } from "../../../shared/machineIdentity";
import { isPeerMissingMethodMessage } from "../../../shared/sentry/expectedFailure";
import { isBotId, type BotId, type BotMachineTarget, type BotQueuedSend, type BotsCallRequest } from "../../../shared/types/bots";

/** The brain's machine method (W2, `multiProjectRpcServer.ts`). */
export const BOTS_CALL_METHOD = "bots.call";

/** What the account queue answered for one send (`CloudChatSendAnswer`, cut down). */
export type BotQueueAnswer =
  | { state: "sent"; messageId: string; wake: { state: BotQueuedSend["wake"]["state"]; launchId?: string | null } }
  | { state: "refused"; code: string | null; message: string }
  | { state: "unsupported" };

export type BotCallRouterDeps = {
  /** This computer's account machine key, or null before it has one. */
  localMachineKey: () => string | null;
  /** The local brain's `bots.call`, or null when this desktop has no brain. */
  callLocal: ((params: Record<string, unknown>) => Promise<unknown>) | null;
  /** The saved connection for a target id or an account machine key, or null. */
  savedTargetId: (machineId: string) => string | null;
  /** A saved connection's display name (never a cloud instance id). */
  targetName: (targetId: string) => string | null;
  isConnected: (targetId: string) => boolean;
  /** Connects (waking a resting DAEX Cloud computer) and resolves once connected; throws otherwise. */
  connect: (targetId: string) => Promise<void>;
  callRemote: (targetId: string, params: Record<string, unknown>) => Promise<unknown>;
  /** The account machine key a saved connection reaches, or null. */
  machineKeyOf: (targetId: string) => string | null;
  /**
   * Pairs this computer with an account machine it never saved (waking a
   * resting cloud computer first) and answers the new target id, or null when
   * that is not possible. Unset until the machine connector is up.
   */
  pairMachineKey?: (() => ((machineKey: string) => Promise<string | null>) | null) | null;
  /**
   * The account queue's send for a cloud chat (`POST /cloud/chats/:m/:c/messages`).
   * Unset until the DAEX Cloud handlers are up (or signed out).
   */
  queueCloudSend?: (() => ((args: { machineKey: string; chatId: string; messageId: string; text: string }) => Promise<BotQueueAnswer>) | null) | null;
  newMessageId: () => string;
};

// Browser-safe (the hosted web client runs this router too): no import from `main/services/shared`.
function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const METHOD_PATTERN = /^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)?$/;

function refuse(message: string): never {
  throw new AdeExpectedError(message, "user");
}

/** The request as sent on the wire, or a plain refusal. */
export function readBotsCallRequest(raw: unknown): BotsCallRequest {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) refuse(`That isn't a call to a ${BRAND.BOT_NOUN}.`);
  const { botId, method, args } = raw as Record<string, unknown>;
  if (!isBotId(botId)) refuse(`That isn't a ${BRAND.BOT_NOUN}'s id.`);
  if (typeof method !== "string" || method.length > 96 || !METHOD_PATTERN.test(method)) {
    refuse(`That isn't something a ${BRAND.BOT_NOUN} can be asked to do.`);
  }
  return { botId, method: method as BotsCallRequest["method"], ...(args !== undefined ? { args } : {}) };
}

/** A `chat.send` the account queue can carry: the scout's chat and plain text, nothing else. */
function queueableSend(req: BotsCallRequest): { chatId: string; text: string } | null {
  if (req.method !== "chat.send") return null;
  const args = req.args;
  if (!args || typeof args !== "object" || Array.isArray(args)) return null;
  const { sessionId, text, ...rest } = args as Record<string, unknown>;
  if (typeof sessionId !== "string" || !sessionId.trim() || typeof text !== "string" || !text.trim()) return null;
  // Attachments, a model change or any other option needs the computer itself.
  if (Object.values(rest).some((value) => value !== undefined && value !== null)) return null;
  return { chatId: sessionId.trim(), text };
}

/**
 * `computerView` for a DAEX Cloud home this computer is not connected to: the
 * computer rests (or another device holds it awake), and either way this read
 * must not wake it. Nothing is open on a resting computer, so `screen` is null.
 */
export function restingComputerView(botId: BotId): {
  botId: BotId;
  sessionId: null;
  laneId: null;
  toolUse: null;
  screen: null;
  resting: true;
} {
  return { botId, sessionId: null, laneId: null, toolUse: null, screen: null, resting: true };
}

function olderBrainError(where: string): AdeExpectedError {
  return new AdeExpectedError(
    `${BRAND.NAME} on ${where} is too old for ${BRAND.BOTS_NAME}. Update it, then try again.`,
    "environment",
  );
}

export function createBotCallRouter(deps: BotCallRouterDeps) {
  const callOn = async (where: string, run: () => Promise<unknown>): Promise<unknown> => {
    try {
      return await run();
    } catch (error) {
      if (isPeerMissingMethodMessage(getErrorMessage(error))) throw olderBrainError(where);
      throw error;
    }
  };

  const callRemoteTarget = async (
    targetId: string,
    params: Record<string, unknown>,
    cloud: boolean,
  ): Promise<unknown> => {
    const name = deps.targetName(targetId) || (cloud ? `your ${BRAND.CLOUD_NAME} computer` : "that computer");
    const wasConnected = deps.isConnected(targetId);
    if (!wasConnected && cloud) {
      // Wakes it and waits: a cloud home answers, it is never "offline".
      await deps.connect(targetId);
    }
    try {
      return await callOn(name, () => deps.callRemote(targetId, params));
    } catch (error) {
      // The machine itself did not answer (as opposed to its brain refusing
      // the call): one of the person's own computers is off.
      if (!cloud && !wasConnected && !deps.isConnected(targetId) && !(error instanceof AdeExpectedError && error.adeExpected === "environment")) {
        throw new AdeExpectedError(
          `${name} is offline. This ${BRAND.BOT_NOUN} lives there, so it answers once that computer is back.`,
          "environment",
          { cause: error },
        );
      }
      throw error;
    }
  };

  const queueSend = async (
    machineKey: string,
    send: { chatId: string; text: string },
  ): Promise<BotQueuedSend | null> => {
    const queue = deps.queueCloudSend?.() ?? null;
    if (!queue) return null;
    const answer = await queue({ machineKey, chatId: send.chatId, messageId: deps.newMessageId(), text: send.text });
    if (answer.state === "unsupported") return null;
    if (answer.state === "refused") refuse(answer.message);
    return { queued: true, messageId: answer.messageId, wake: { state: answer.wake.state, launchId: answer.wake.launchId ?? null } };
  };

  return {
    /**
     * Sends one call to the scout's home and answers what it answered (or a
     * `BotQueuedSend` for a send the account queue carries).
     */
    async call(rawRequest: unknown, rawTarget: unknown): Promise<unknown> {
      const req = readBotsCallRequest(rawRequest);
      const target = (rawTarget && typeof rawTarget === "object" ? rawTarget : {}) as Partial<BotMachineTarget>;
      const machineId = typeof target.machineId === "string" ? target.machineId.trim() : "";
      if (!machineId) {
        refuse(`${BRAND.NAME} doesn't know which computer this ${BRAND.BOT_NOUN} lives on, so it sent nothing. Choose its home in its settings.`);
      }
      const cloud = typeof target.cloudInstanceId === "string" && target.cloudInstanceId.trim().length > 0;
      const params = req as unknown as Record<string, unknown>;

      if (machineId === THIS_MACHINE_ID || sameMachineKey(deps.localMachineKey(), machineId)) {
        const callLocal = deps.callLocal;
        if (!callLocal) {
          throw new AdeExpectedError(
            `${BRAND.NAME}'s background service isn't running on this computer, so this ${BRAND.BOT_NOUN} can't answer here right now.`,
            "environment",
          );
        }
        return await callOn("this computer", () => callLocal(params));
      }

      let targetId = deps.savedTargetId(machineId);
      // What a resting DAEX Cloud scout has open is nothing: a computer's
      // screens stop with its brain, so the answer never wakes it to say so.
      if (cloud && req.method === "computerView" && (!targetId || !deps.isConnected(targetId))) {
        return restingComputerView(req.botId);
      }
      if (targetId) {
        if (cloud && !deps.isConnected(targetId)) {
          const send = queueableSend(req);
          const machineKey = deps.machineKeyOf(targetId);
          if (send && machineKey) {
            const queued = await queueSend(machineKey, send);
            if (queued) return queued;
          }
        }
        return await callRemoteTarget(targetId, params, cloud);
      }

      if (!cloud) {
        refuse(`${BRAND.NAME} on this computer isn't connected to the computer this ${BRAND.BOT_NOUN} lives on. Connect to it from Machines, then try again.`);
      }
      // A DAEX Cloud home this computer never saved: `machineId` is its account key.
      const send = queueableSend(req);
      if (send) {
        const queued = await queueSend(machineId, send);
        if (queued) return queued;
      }
      const pair = deps.pairMachineKey?.() ?? null;
      targetId = pair ? await pair(machineId) : null;
      if (!targetId) {
        throw new AdeExpectedError(
          `${BRAND.NAME} couldn't reach this ${BRAND.BOT_NOUN}'s ${BRAND.CLOUD_NAME} computer just now. Try again in a minute.`,
          "environment",
        );
      }
      return await callRemoteTarget(targetId, params, true);
    },
  };
}

export type BotCallRouter = ReturnType<typeof createBotCallRouter>;
