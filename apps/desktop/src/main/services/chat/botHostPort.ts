/**
 * DAEX Scouts (`bot` in code): what a chat service asks of the brain's scouts
 * host (`apps/ade-cli/src/services/bots/botHostRouter.ts`).
 *
 * A chat service never routes. A scout's chat and memory live on its home
 * only, so every call for another scout goes to the brain, which sends it to
 * that scout's home: in-process when the home is this machine, over
 * `machines.call` to another of the person's computers, and through the
 * account's queue for a DAEX Cloud home that rests (CLAUDE.md, "Built for
 * remote machines"). A runtime with no port (desktop-only, tests) has no
 * scout tools.
 */
import type { BotAskArgs, BotAskResult, BotId, BotRegistryWrite, BotsCallRequest } from "../../../shared/types/bots";

export type BotHostPort = {
  /** Writes registry rows (one per part), in order. Rejects when the account refuses a row. */
  writeRegistry(writes: BotRegistryWrite[]): Promise<void>;
  /**
   * Sends one call to the scout's home and answers with what the home
   * answered. Throws with a plain sentence when the home is one of the
   * person's computers and it is off.
   */
  call(req: BotsCallRequest): Promise<unknown>;
  /**
   * Sends an ask to the scout's home. Before the ask leaves, the brain
   * records on THIS machine who waits for the answer
   * (`crossScopeChats.recordRemoteChild` under
   * `botAskChildSessionId(botId, requestId)`, with `replyTo.wakeToken`), so
   * the answer is accepted here and nowhere else. A refusal is an answer,
   * never a throw.
   */
  ask(ask: BotAskArgs): Promise<BotAskResult>;
  /**
   * Gives a newly made scout its first message (the job the person stated).
   * The home creates the scout's chat if it has none.
   */
  startScout(botId: BotId, firstMessage: string): Promise<void>;
};
