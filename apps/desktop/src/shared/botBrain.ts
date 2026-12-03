/**
 * DAEX Scouts: which models a scout can run on, by where it runs, in words.
 *
 * A project's CTO in its project runtime runs on every CTO provider
 * (`CTO_LIVE_REDIRECT_PROVIDERS`). A scout in its home's bots scope runs on
 * the narrower `BOTS_SCOPE_SCOUT_PROVIDERS` (no OpenCode: see
 * `BOTS_SCOPE_UNSUPPORTED_PROVIDERS`). The chat service holds the same line
 * by the chat itself (`ctoMayRunOn`: a bots-scope chat carries its `botId`);
 * these are the rules and sentences a picker, the CLI and the registry use
 * before a chat exists. Pure; runs everywhere.
 */
import { BRAND } from "./brand";
import { fallbackProviderListText } from "./chatFallbackChain";
import { getModelById, resolveChatProviderForDescriptor } from "./modelRegistry";
import { providerDisplayLabel } from "./pendingInputLabels";
import type { ProviderId } from "./providerCapabilities";
import {
  BOTS_SCOPE_SCOUT_PROVIDERS,
  BOTS_SCOPE_UNSUPPORTED_PROVIDERS,
  CTO_LIVE_REDIRECT_PROVIDERS,
  providerRunsBotsScopeScout,
  providerSupportsLiveRedirect,
} from "./types/chat";

/** Enough of a scout to say where it runs: its id, and its home's kind when known. */
export type BotWhere = { id: string; home?: { kind: string } | null };

/**
 * Whether this scout runs in its home's bots scope: every scout but a
 * project's CTO, and a project's CTO whose home is a DAEX Cloud computer
 * (that computer hosts it in its bots scope, `cloudBootBot.ts`). A project's
 * CTO on one of the person's own computers runs in its project runtime when
 * that computer has the checkout and in the bots scope when not; only that
 * home knows, and its chat service holds the line there.
 */
export function botRunsInBotsScope(bot: BotWhere): boolean {
  return !bot.id.startsWith("cto_") || bot.home?.kind === "cloud";
}

/** Whether this scout can run on `provider`, by where it runs. */
export function botMayRunOnProvider(bot: BotWhere, provider: string): boolean {
  return botRunsInBotsScope(bot) ? providerRunsBotsScopeScout(provider) : providerSupportsLiveRedirect(provider);
}

/**
 * Why this scout can't run on this model, as one plain sentence, or null when
 * it can. An id this build does not know is null too: the home checks it
 * against its own list.
 */
export function botBrainRefusal(bot: BotWhere, modelId: string | null | undefined): string | null {
  const id = modelId?.trim();
  const descriptor = id ? getModelById(id) : null;
  if (!descriptor) return null;
  const provider = resolveChatProviderForDescriptor(descriptor).provider;
  if (botMayRunOnProvider(bot, provider)) return null;
  const inBotsScope = botRunsInBotsScope(bot);
  const reason = inBotsScope ? BOTS_SCOPE_UNSUPPORTED_PROVIDERS[provider as ProviderId] : undefined;
  if (reason) {
    return `A ${BRAND.BOT_NOUN} can run on ${providerDisplayLabel(provider, provider)} only as a project's CTO on a computer with that project: ${reason}.`;
  }
  const allowed = inBotsScope ? BOTS_SCOPE_SCOUT_PROVIDERS : CTO_LIVE_REDIRECT_PROVIDERS;
  return `This ${BRAND.BOT_NOUN} runs only on ${fallbackProviderListText(allowed)} models, which take a new message mid-turn.`;
}

/**
 * What a screen shows for a scout whose stored model (`bot.brain`) its home
 * won't run, or null when the stored model is fine: the scout keeps working
 * on its home's default model until the person picks another.
 */
export function botBrainNotice(bot: BotWhere & { brain?: { modelId?: string | null } | null }): string | null {
  const refusal = botBrainRefusal(bot, bot.brain?.modelId);
  return refusal ? `${refusal} It uses its home's default model until you pick another.` : null;
}

/**
 * Why moving this scout to `home` is refused, or null: a project's CTO on a
 * model only its project runtime runs (OpenCode) cannot move to a DAEX Cloud
 * computer, which hosts it in the bots scope. A move to one of the person's
 * computers goes ahead: there it runs in its project when the checkout is
 * there, and falls back to the home's default model when not.
 */
export function botHomeMoveRefusal(
  bot: BotWhere & { brain?: { modelId?: string | null } | null },
  home: { kind: string },
): string | null {
  if (botRunsInBotsScope(bot) || !botRunsInBotsScope({ id: bot.id, home })) return null;
  const refusal = botBrainRefusal({ id: bot.id, home }, bot.brain?.modelId);
  return refusal ? `${refusal} Pick another model for it first, then move it to ${BRAND.CLOUD_NAME}.` : null;
}
