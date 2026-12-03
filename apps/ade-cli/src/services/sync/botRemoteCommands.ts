/**
 * DAEX Scouts (`bot` in code) over sync: the phone's and the web client's
 * way to the scouts this brain hosts and to the account's registry.
 *
 * Runtime-scoped (no project): the Scouts tab has no project binding.
 * - `bots.list`: the registry as this machine's cache has it.
 * - `bots.call`: one `BotsCallRequest` on a scout hosted HERE (the router
 *   refuses one hosted elsewhere with `bot_not_hosted_here`; the client
 *   sends it to the scout's home). The caller is the person's own client
 *   (`userClient`), at cto role; a read-only peer (a lane-sharing guest's
 *   read) gets only `ask` and the read methods. The scouts host applies the
 *   shared policy (`botsCallRefusal`).
 * - `bots.registryWrite`: one registry write, checked like the desktop's.
 *
 * Served by both sync ingresses: the project host (`syncRemoteCommandService`)
 * and the brain's projectless ingress (`brainProjectActionsSyncHandler`).
 */
import { BRAND } from "../../../../desktop/src/shared/brand";
import type { SyncRemoteCommandAction, SyncRemoteCommandDescriptor } from "../../../../desktop/src/shared/types";
import { BOTS_CALL_READ_METHODS, type BotsCallCaller } from "../../../../desktop/src/main/services/adeActions/actionPolicy";
import { readBotRegistryWrite } from "../../../../desktop/src/main/services/bots/botRegistryWrites";
import type { BotEvent, BotId, BotRegistryParse, BotRegistryWrite } from "../../../../desktop/src/shared/types/bots";

/** What sync needs from the brain's scouts host (`ScoutsLink`). */
export type BotsSyncHost = {
  list(): BotRegistryParse;
  available(): boolean;
  call(raw: unknown, caller: BotsCallCaller): Promise<unknown>;
  writeRegistry(writes: BotRegistryWrite[]): Promise<void>;
  /** The router's events (`bots_event`); returns the stop. */
  subscribe?(listener: (event: BotEvent) => void): () => void;
  /**
   * Where a scout's chat lives on this machine, as the project id the chat
   * readers know (its project's id, or the bots scope's); null when this
   * machine does not host it.
   */
  chatTarget?(botId: BotId): { projectId: string } | null;
};

/** The envelope a scout's change goes out in, to the person's own devices. */
export const BOTS_EVENT_ENVELOPE = "bots_event" as const;

/** A project id no registered project has: a scout chat this machine does not host is served as unknown. */
const BOT_CHAT_NOT_HERE = "daex-bot-not-here";

/** True for a chat envelope payload addressed to a scout (`chatScope: "bot"`). */
export function isBotChatPayload(payload: Record<string, unknown> | null | undefined): payload is Record<string, unknown> {
  return payload?.chatScope === "bot";
}

/**
 * A `chatScope: "bot"` chat payload (`chat_subscribe`, `chat_unsubscribe`,
 * `chat_history`, `chat_tool_result`), readdressed to the project the scout's
 * chat lives in on this machine, so the ordinary chat readers serve it: the
 * host's own project live, another project or the bots scope from its
 * transcript file. A scout this machine does not host gets a project id no
 * project has, and the readers answer "not found". Client project fields are
 * dropped: the scout names its own place.
 */
export function botChatPayload(host: BotsSyncHost | null | undefined, payload: Record<string, unknown>): Record<string, unknown> {
  const { chatScope: _scope, botId: rawBotId, projectId: _projectId, projectRootPath: _root, ...rest } = payload;
  const botId = typeof rawBotId === "string" ? rawBotId.trim() : "";
  let target: { projectId: string } | null = null;
  try {
    target = botId ? host?.chatTarget?.(botId as BotId) ?? null : null;
  } catch {
    target = null;
  }
  return { ...rest, projectId: target?.projectId ?? BOT_CHAT_NOT_HERE };
}

export const BOTS_SYNC_ACTIONS = ["bots.list", "bots.call", "bots.registryWrite"] as const satisfies readonly SyncRemoteCommandAction[];
export type BotsSyncAction = (typeof BOTS_SYNC_ACTIONS)[number];

export function isBotsSyncAction(action: string): action is BotsSyncAction {
  return (BOTS_SYNC_ACTIONS as readonly string[]).includes(action);
}

const EMPTY: BotRegistryParse = { bots: [], deleted: [], skipped: [] };

export function botsRemoteCommandDescriptors(): SyncRemoteCommandDescriptor[] {
  return [
    { action: "bots.list", scope: "runtime", policy: { viewerAllowed: true } },
    { action: "bots.call", scope: "runtime", policy: { viewerAllowed: true, queueable: false } },
    { action: "bots.registryWrite", scope: "runtime", policy: { viewerAllowed: true, queueable: false } },
  ];
}

/** Runs one `bots.*` sync command. Throws a plain sentence on a refusal. */
export async function runBotsRemoteCommand(
  host: BotsSyncHost | null | undefined,
  action: BotsSyncAction,
  payload: Record<string, unknown>,
  context: { readOnly?: boolean },
): Promise<unknown> {
  if (action === "bots.list") {
    if (!host) return { available: false, value: EMPTY };
    return { available: host.available(), value: host.list() };
  }
  if (!host) throw new Error(`${BRAND.BOTS_NAME} aren't available on this computer.`);
  if (action === "bots.call") {
    const method = typeof payload.method === "string" ? payload.method.trim() : "";
    if (context.readOnly && method !== "ask" && !(BOTS_CALL_READ_METHODS as readonly string[]).includes(method)) {
      throw new Error(`This connection can only read a ${BRAND.BOT_NOUN} or ask it (bots.${method || "call"}).`);
    }
    return await host.call(payload, { role: "cto", userClient: !context.readOnly, remoteBrain: false });
  }
  if (context.readOnly) throw new Error(`This connection can't change ${BRAND.BOTS_NOUN}.`);
  const write = readBotRegistryWrite("write" in payload ? payload.write : payload);
  await host.writeRegistry([write]);
  return { ok: true };
}

type Registrar = (
  action: SyncRemoteCommandAction,
  policy: { viewerAllowed: boolean; queueable?: boolean },
  handler: (payload: Record<string, unknown>, context: { readOnly?: boolean }) => Promise<unknown>,
  scope?: "runtime" | "project",
) => void;

/** The project host's registration (`syncRemoteCommandService`). */
export function registerBotRemoteCommands(args: { bots?: (() => BotsSyncHost | null) | null }, register: Registrar): void {
  for (const descriptor of botsRemoteCommandDescriptors()) {
    const action = descriptor.action as BotsSyncAction;
    register(
      action,
      { viewerAllowed: descriptor.policy.viewerAllowed, ...(descriptor.policy.queueable === false ? { queueable: false } : {}) },
      async (payload, context) => await runBotsRemoteCommand(args.bots?.() ?? null, action, payload, context),
      "runtime",
    );
  }
}
