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
import type { BotRegistryParse, BotRegistryWrite } from "../../../../desktop/src/shared/types/bots";

/** What sync needs from the brain's scouts host (`ScoutsLink`). */
export type BotsSyncHost = {
  list(): BotRegistryParse;
  available(): boolean;
  call(raw: unknown, caller: BotsCallCaller): Promise<unknown>;
  writeRegistry(writes: BotRegistryWrite[]): Promise<void>;
};

/** Not in desktop's closed `SyncRemoteCommandAction` union yet; cast where registered. */
export const BOTS_SYNC_ACTIONS = ["bots.list", "bots.call", "bots.registryWrite"] as const;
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
      action as unknown as SyncRemoteCommandAction,
      { viewerAllowed: descriptor.policy.viewerAllowed, ...(descriptor.policy.queueable === false ? { queueable: false } : {}) },
      async (payload, context) => await runBotsRemoteCommand(args.bots?.() ?? null, action, payload, context),
      "runtime",
    );
  }
}
