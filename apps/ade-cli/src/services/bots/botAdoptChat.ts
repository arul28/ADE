/**
 * DAEX Scouts: a plain chat made a scout ("Make this a scout",
 * `bots.adoptChat`), on the machine where the chat lives.
 *
 * - Only a project-less chat on this computer, one the person started (not a
 *   chat another chat started), between turns, on a model a scout runs on
 *   (one that takes a new message mid-turn), with the person signed in and the account
 *   under `BOTS_MAX_PER_ACCOUNT`. Not on a DAEX Cloud computer: a cloud
 *   computer exists for its one lane, and a cloud scout gets its own.
 *   Each refusal is one plain sentence.
 * - Its history comes along: the chat is made again in the bots scope as the
 *   scout's one chat (`restoreSavedCloudChat` with the scout's identity), with
 *   the agent's own history when its provider can carry it (the same capsule
 *   a DAEX Cloud computer saves at rest) and a replay of the transcript
 *   otherwise. The new chat has a new id; the plain chat then goes to Recently
 *   deleted, so it is listed once.
 * - Order, so nothing is lost and no second chat starts: the scout's chat is
 *   made first, then the registry rows (the bots scope, booted here if this
 *   is the first scout, then hosts the scout on that chat), then the plain
 *   chat is deleted, only once the scout is hosted on the new chat. A failed
 *   registry write deletes the scout's rows already written and takes the new
 *   chat away again; a failed hosting keeps the plain chat.
 * - What stays behind: the chats the plain chat started stay plain chats where
 *   they are, and its proof stays with it in Recently deleted. The scout's
 *   Activity starts with what it does from now on.
 */
import { randomUUID } from "node:crypto";
import os from "node:os";
import { BRAND } from "../../../../desktop/src/shared/brand";
import { botBrainRefusal } from "../../../../desktop/src/shared/botBrain";
import { defaultBotLookFor, newBotId, normalizeBotLook, normalizeBotName } from "../../../../desktop/src/shared/botRegistry";
import {
  BOTS_MAX_PER_ACCOUNT,
  type BotId,
  type BotLook,
  type BotRegistryWrite,
} from "../../../../desktop/src/shared/types/bots";
import type { AdeRuntime } from "../../bootstrap";
import type { BotRegistryStore } from "./botRegistryStore";

/** One refusal, as a plain sentence; `code` for a client that branches. */
export class BotAdoptError extends Error {
  constructor(message: string, readonly code: string, readonly kind: "params" | "refused" = "refused") {
    super(message);
  }
}

export type BotAdoptArgs = { sessionId: string; name: string; look?: unknown };

export type BotAdoptDeps = {
  registry: Pick<BotRegistryStore, "available" | "read" | "write">;
  signedIn: () => boolean;
  localDeviceId: () => string | null;
  /** This computer's name in DAEX (its device record's), for the scout's home. */
  localMachineName?: () => string | null | Promise<string | null>;
  cloudInstanceId: () => string | null;
  /** Where a chat lives on this machine; boots nothing. */
  locateChat: (sessionId: string) => Promise<{ scope: { kind: string }; runtime?: AdeRuntime } | null>;
  /** The bots scope: its runtime (booted when needed), its lane, and hosting a scout. */
  botsScope: () => {
    runtimeForDelivery(): Promise<AdeRuntime>;
    laneId(runtime: AdeRuntime): Promise<string>;
    hostScout(botId: BotId): Promise<{ runtime: AdeRuntime }>;
  } | null;
  logger: { info(event: string, meta?: Record<string, unknown>): void; warn(event: string, meta?: Record<string, unknown>): void };
  now?: () => Date;
};

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export function readBotAdoptArgs(raw: unknown): BotAdoptArgs {
  const record = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  const sessionId = typeof record.sessionId === "string" ? record.sessionId.trim() : "";
  if (!sessionId) throw new BotAdoptError("Pick the chat to make a scout.", "invalid_params", "params");
  const name = normalizeBotName(typeof record.name === "string" ? record.name : "");
  if (!name) throw new BotAdoptError(`A ${BRAND.BOT_NOUN} needs a name (letters, numbers and spaces).`, "invalid_params", "params");
  return { sessionId, name, look: record.look };
}

export async function adoptChatAsBot(deps: BotAdoptDeps, raw: unknown): Promise<{ botId: BotId; sessionId: string }> {
  const args = readBotAdoptArgs(raw);
  const refuse = (message: string, code: string): never => {
    throw new BotAdoptError(message, code);
  };

  if (!deps.signedIn() || !deps.registry.available()) {
    refuse(`Sign in to ${BRAND.NAME} to make a ${BRAND.BOT_NOUN}.`, "not_signed_in");
  }
  if (deps.cloudInstanceId()) {
    refuse(`A chat on a ${BRAND.CLOUD_NAME} computer can't become a ${BRAND.BOT_NOUN}. Make a new ${BRAND.BOT_NOUN} instead; it gets a computer of its own.`, "cloud_computer");
  }
  const deviceId = deps.localDeviceId();
  if (!deviceId) refuse(`This computer has no ${BRAND.NAME} device id yet, so it can't be a ${BRAND.BOT_NOUN}'s home.`, "no_device_id");
  const registry = deps.registry.read();
  if (registry.bots.length >= BOTS_MAX_PER_ACCOUNT) {
    refuse(`Your account has ${BOTS_MAX_PER_ACCOUNT} ${BRAND.BOTS_NOUN}, the most it can have. Delete one to make another.`, "bot_limit");
  }

  const located = await deps.locateChat(args.sessionId);
  if (!located) refuse("That chat isn't on this computer.", "chat_not_found");
  if (located!.scope.kind === "bots") refuse(`That chat is already a ${BRAND.BOT_NOUN}'s.`, "already_bot");
  if (located!.scope.kind === "project") {
    refuse(`Only a chat outside a project can become a ${BRAND.BOT_NOUN}. This one belongs to a project.`, "project_chat");
  }
  const source = located!.runtime?.agentChatService ?? null;
  if (!source) refuse("That chat isn't on this computer.", "chat_not_found");
  const summary = await source!.getSessionSummary(args.sessionId);
  if (!summary) refuse("That chat isn't on this computer.", "chat_not_found");
  const row = summary! as typeof summary & { orchestrationParentSessionId?: string | null };
  if (row.identityKey || row.botId) refuse(`That chat is already a ${BRAND.BOT_NOUN}'s.`, "already_bot");
  if (row.orchestrationParentSessionId) {
    refuse(`Only a chat you started can become a ${BRAND.BOT_NOUN}; another chat started this one.`, "child_chat");
  }
  if (row.status === "active") refuse(`That chat is working. Wait for its turn to end, then make it a ${BRAND.BOT_NOUN}.`, "turn_running");
  const modelId = row.modelId?.trim() ?? "";
  if (!modelId) refuse(`That chat has no model, so it can't become a ${BRAND.BOT_NOUN}.`, "no_model");

  const botId = newBotId();
  const brainRefusal = botBrainRefusal(modelId);
  if (brainRefusal) refuse(`${brainRefusal} Switch the chat to another model first.`, "model_not_allowed");

  const scope = deps.botsScope();
  if (!scope) refuse(`${BRAND.BOTS_NAME} aren't available on this computer.`, "unavailable");

  // 1. Its history: the provider's own when it can travel, and the transcript.
  //    The capsule refuses a chat whose turn started meanwhile.
  const handoffId = `adopt:${botId}`;
  let capsule: Awaited<ReturnType<NonNullable<typeof source>["prepareCloudRestCapsule"]>>["capsule"] | null = null;
  try {
    capsule = (await source!.prepareCloudRestCapsule({ sourceSessionId: args.sessionId, handoffId, targetModelId: modelId })).capsule;
  } catch (error) {
    const message = errorText(error);
    if ((await source!.getSessionSummary(args.sessionId))?.status === "active") {
      refuse(`That chat is working. Wait for its turn to end, then make it a ${BRAND.BOT_NOUN}.`, "turn_running");
    }
    // No capsule: the scout's chat replays the transcript instead.
    deps.logger.info("bots.adopt_capsule_skipped", { sessionId: args.sessionId, error: message });
  }
  const envelopes = source!.readFullTranscriptEnvelopes(args.sessionId);

  // 2. The scout's chat, in the bots scope (booted here when this is its first scout).
  const runtime = await scope!.runtimeForDelivery();
  const target = runtime.agentChatService;
  if (!target) refuse(`The ${BRAND.BOTS_NOUN}' chat service isn't running here.`, "unavailable");
  const laneId = await scope!.laneId(runtime);
  const newSessionId = randomUUID();
  await target!.restoreSavedCloudChat({
    sessionId: newSessionId,
    laneId,
    modelId,
    title: row.title ?? null,
    envelopes,
    capsule,
    identity: { identityKey: "cto", botId },
  });

  // 3. The registry rows: the scout, no project, home = this computer.
  const at = (deps.now?.() ?? new Date()).toISOString();
  const machineName = (await Promise.resolve(deps.localMachineName?.()).catch(() => null))?.trim()
    || os.hostname().trim()
    || "This computer";
  // The look the person picked, else the default a new scout gets (a twin wears the first free skin).
  const look: BotLook = args.look && typeof args.look === "object"
    ? normalizeBotLook(args.look, args.name.toLowerCase())
    : defaultBotLookFor(args.name.toLowerCase(), registry.bots.map((bot) => bot.look));
  const writes: BotRegistryWrite[] = [
    {
      part: "bot",
      botId,
      value: { v: 1, id: botId, kind: "bot", name: args.name, look, createdAt: at, createdBy: { kind: "person" } },
    } as BotRegistryWrite,
    { part: "project", botId, value: null } as BotRegistryWrite,
    {
      part: "home",
      botId,
      value: { kind: "machine", deviceId: deviceId!, name: machineName, hostname: os.hostname() || null, chosenAt: at },
    } as BotRegistryWrite,
  ];
  try {
    await deps.registry.write(writes);
  } catch (error) {
    // The rows land one at a time: a scout record already written would stay
    // with no home and count toward the account's limit. Its delete takes it
    // back (the registry never removes a row; a tombstone hides the rest).
    if (deps.registry.read().bots.some((bot) => bot.id === botId)) {
      await deps.registry.write([{ part: "deleted", botId, value: { v: 1, deletedAt: at } }]).catch((cleanup: unknown) => {
        deps.logger.warn("bots.adopt_rollback_failed", { botId, error: errorText(cleanup) });
      });
    }
    await target!.deleteSession({ sessionId: newSessionId }).catch((cleanup: unknown) => {
      deps.logger.warn("bots.adopt_cleanup_failed", { botId, sessionId: newSessionId, error: errorText(cleanup) });
    });
    throw error;
  }

  // 4. Hosted on that chat, then the plain chat goes to Recently deleted.
  try {
    await scope!.hostScout(botId);
    const hostedOn = (await target!.listBotSessions(botId))[0]?.sessionId ?? null;
    if (hostedOn !== newSessionId) throw new Error(`the ${BRAND.BOT_NOUN} is hosted on ${hostedOn ?? "no chat"}`);
    await source!.deleteSession({ sessionId: args.sessionId });
  } catch (error) {
    // The scout and its chat are made; the plain chat stays so nothing is lost.
    deps.logger.warn("bots.adopt_source_kept", { botId, sessionId: args.sessionId, error: errorText(error) });
  }
  deps.logger.info("bots.chat_adopted", { botId, from: args.sessionId, sessionId: newSessionId, carried: capsule ? "capsule" : "replay" });
  return { botId, sessionId: newSessionId };
}
