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
 * - `bots.adoptChat`: a plain chat on this machine made a scout
 *   (`{sessionId, name, look}` -> `{botId, sessionId}`); the person's own
 *   devices only, never a read-only peer.
 * - `bots.screenSubscribe` / `bots.screenUnsubscribe` / `bots.screenStop`: a
 *   scout's own screen on this machine, live, for the person's own devices.
 *   The records go out as `macDesktop.streamRecord` / `macDesktop.streamEnded`,
 *   the same pushes a lane's screen sends, so the phone and the web client
 *   play it with the player they have. What is open is `bots.call`
 *   `computerView`. A read-only peer (a lane-sharing guest) gets none of them.
 *
 * Served by both sync ingresses: the project host (`syncRemoteCommandService`)
 * and the brain's projectless ingress (`brainProjectActionsSyncHandler`).
 */
import { BRAND } from "../../../../desktop/src/shared/brand";
import type { SyncRemoteCommandAction, SyncRemoteCommandDescriptor } from "../../../../desktop/src/shared/types";
import { BOTS_CALL_READ_METHODS, type BotsCallCaller } from "../../../../desktop/src/main/services/adeActions/actionPolicy";
import { readBotRegistryChange } from "../../../../desktop/src/main/services/bots/botRegistryWrites";
import { isBotId, type BotEvent, type BotId, type BotRegistryParse, type BotRegistryChange } from "../../../../desktop/src/shared/types/bots";
import type { SyncMacDesktopStreamSubscribeResult } from "../../../../desktop/src/shared/types/sync";
import type { MacDesktopSyncStreamSink } from "../../../../desktop/src/main/services/macDesktop/macDesktopSyncStream";

/** A scout's own screen on this machine, for a sync viewer (`bots.screen*`). */
export type BotScreenSyncHost = {
  /** Live records through `sink` until unsubscribed or the socket closes. Refuses when the scout has no screen open; never starts one. */
  subscribe(args: {
    subscriptionId: string;
    connectionId: string;
    viewerLabel?: string | null;
    sink: MacDesktopSyncStreamSink;
  }): Promise<SyncMacDesktopStreamSubscribeResult>;
  stop(): Promise<unknown>;
};

/** What sync needs from the brain's scouts host (`ScoutsLink`). */
export type BotsSyncHost = {
  list(): BotRegistryParse;
  available(): boolean;
  call(raw: unknown, caller: BotsCallCaller): Promise<unknown>;
  writeRegistry(writes: BotRegistryChange[]): Promise<void>;
  /** A plain chat here made a scout (`bots.adoptChat`). */
  adoptChat?(raw: unknown, caller: BotsCallCaller): Promise<unknown>;
  /** The router's events (`bots_event`); returns the stop. */
  subscribe?(listener: (event: BotEvent) => void): () => void;
  /**
   * Where a scout's chat lives on this machine, as the project id the chat
   * readers know (its project's id, or the bots scope's); null when this
   * machine does not host it.
   */
  chatTarget?(botId: BotId): { projectId: string } | null;
  /** A scout's own screen here, or null when this machine does not host it or holds no screen for it. Never boots anything. */
  screen?(botId: BotId): BotScreenSyncHost | null;
  /** Ends one viewer's stream; only the connection that subscribed may. */
  unsubscribeScreen?(subscriptionId: string, connectionId: string | null): { ok: boolean };
  /** A sync socket closed: every scout screen stream it held ends. */
  releaseScreenConnection?(connectionId: string): void;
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

export const BOT_SCREEN_SYNC_ACTIONS = ["bots.screenSubscribe", "bots.screenUnsubscribe", "bots.screenStop"] as const satisfies readonly SyncRemoteCommandAction[];
export const BOTS_SYNC_ACTIONS = ["bots.list", "bots.call", "bots.registryWrite", "bots.adoptChat", ...BOT_SCREEN_SYNC_ACTIONS] as const satisfies readonly SyncRemoteCommandAction[];
export type BotsSyncAction = (typeof BOTS_SYNC_ACTIONS)[number];
type BotScreenSyncAction = (typeof BOT_SCREEN_SYNC_ACTIONS)[number];

export function isBotsSyncAction(action: string): action is BotsSyncAction {
  return (BOTS_SYNC_ACTIONS as readonly string[]).includes(action);
}

/** The screen actions need the socket's stream sink (`bots.screenSubscribe`, `bots.screenUnsubscribe`). */
export function isBotScreenStreamAction(action: string): boolean {
  return action === "bots.screenSubscribe" || action === "bots.screenUnsubscribe";
}

const EMPTY: BotRegistryParse = { bots: [], deleted: [], skipped: [] };

export function botsRemoteCommandDescriptors(): SyncRemoteCommandDescriptor[] {
  return [
    { action: "bots.list", scope: "runtime", policy: { viewerAllowed: true } },
    { action: "bots.call", scope: "runtime", policy: { viewerAllowed: true, queueable: false } },
    { action: "bots.registryWrite", scope: "runtime", policy: { viewerAllowed: true, queueable: false } },
    { action: "bots.adoptChat", scope: "runtime", policy: { viewerAllowed: true, queueable: false } },
    // The phone is a viewer device and watches; a read-only peer is refused in the handler.
    { action: "bots.screenSubscribe", scope: "runtime", policy: { viewerAllowed: true, queueable: false } },
    { action: "bots.screenUnsubscribe", scope: "runtime", policy: { viewerAllowed: true, queueable: false } },
    { action: "bots.screenStop", scope: "runtime", policy: { viewerAllowed: true, queueable: false } },
  ];
}

function requiredText(value: unknown, message: string): string {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text) throw new Error(message);
  return text;
}

async function runBotScreenCommand(
  host: BotsSyncHost,
  action: BotScreenSyncAction,
  payload: Record<string, unknown>,
  sink: MacDesktopSyncStreamSink | undefined,
): Promise<unknown> {
  if (action === "bots.screenUnsubscribe") {
    const subscriptionId = requiredText(payload.subscriptionId, "bots.screenUnsubscribe requires subscriptionId.");
    return host.unsubscribeScreen?.(subscriptionId, sink?.connectionId ?? null) ?? { ok: false };
  }
  const botId = typeof payload.botId === "string" ? payload.botId.trim() : "";
  if (!isBotId(botId)) throw new Error(`That isn't a ${BRAND.BOT_NOUN}'s id.`);
  const screen = host.screen?.(botId) ?? null;
  if (!screen) {
    const here = (() => {
      try {
        return Boolean(host.chatTarget?.(botId));
      } catch {
        return false;
      }
    })();
    throw new Error(here
      ? `This ${BRAND.BOT_NOUN} has no screen open.`
      : `This ${BRAND.BOT_NOUN} doesn't live on this computer.`);
  }
  if (action === "bots.screenStop") return await screen.stop();
  if (!sink) throw new Error("bots.screenSubscribe requires a live sync connection.");
  const viewerLabel = typeof payload.viewerLabel === "string" ? payload.viewerLabel.trim() || null : null;
  return await screen.subscribe({
    subscriptionId: requiredText(payload.subscriptionId, "bots.screenSubscribe requires subscriptionId."),
    connectionId: sink.connectionId,
    viewerLabel,
    sink,
  });
}

/** Runs one `bots.*` sync command. Throws a plain sentence on a refusal. */
export async function runBotsRemoteCommand(
  host: BotsSyncHost | null | undefined,
  action: BotsSyncAction,
  payload: Record<string, unknown>,
  context: { readOnly?: boolean; macDesktopStream?: MacDesktopSyncStreamSink },
): Promise<unknown> {
  if (action === "bots.list") {
    if (!host) return { available: false, value: EMPTY };
    return { available: host.available(), value: host.list() };
  }
  if (!host) throw new Error(`${BRAND.BOTS_NAME} aren't available on this computer.`);
  if ((BOT_SCREEN_SYNC_ACTIONS as readonly string[]).includes(action)) {
    if (context.readOnly) throw new Error(`Only your own devices can watch or stop a ${BRAND.BOT_NOUN}'s screen.`);
    return await runBotScreenCommand(host, action as BotScreenSyncAction, payload, context.macDesktopStream);
  }
  if (action === "bots.call") {
    const method = typeof payload.method === "string" ? payload.method.trim() : "";
    if (context.readOnly && method !== "ask" && !(BOTS_CALL_READ_METHODS as readonly string[]).includes(method)) {
      throw new Error(`This connection can only read a ${BRAND.BOT_NOUN} or ask it (bots.${method || "call"}).`);
    }
    return await host.call(payload, { role: "cto", userClient: !context.readOnly, remoteBrain: false });
  }
  if (context.readOnly) throw new Error(`This connection can't change ${BRAND.BOTS_NOUN}.`);
  if (action === "bots.adoptChat") {
    if (!host.adoptChat) throw new Error(`${BRAND.NAME} on this computer is too old to make a chat a ${BRAND.BOT_NOUN}. Update it, then try again.`);
    return await host.adoptChat(payload, { role: "cto", userClient: true, remoteBrain: false });
  }
  // A scout's part, or the account's pins (no scout id).
  const write = readBotRegistryChange("write" in payload ? payload.write : payload);
  await host.writeRegistry([write]);
  return { ok: true };
}

type Registrar = (
  action: SyncRemoteCommandAction,
  policy: { viewerAllowed: boolean; queueable?: boolean },
  handler: (payload: Record<string, unknown>, context: { readOnly?: boolean; macDesktopStream?: MacDesktopSyncStreamSink }) => Promise<unknown>,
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
