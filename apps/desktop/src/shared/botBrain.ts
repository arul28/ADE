/**
 * DAEX Scouts: which models a scout can run on, in words.
 *
 * Every scout, a project's CTO included, runs on a CTO provider
 * (`CTO_LIVE_REDIRECT_PROVIDERS`: a new message joins the running turn),
 * wherever it runs: its project runtime or its home's bots scope. OpenCode
 * runs in the bots scope too (checked live 2026-12-03: an OpenCode scout's
 * shell names its own chat, which its `daex` commands need). The chat service
 * holds the same line by the chat itself (`ctoMayRunOn`); these are the rule
 * and the sentence a picker, the CLI and the registry use before a chat
 * exists. Pure; runs everywhere.
 */
import { BRAND } from "./brand";
import { fallbackProviderListText } from "./chatFallbackChain";
import { getModelById, resolveChatProviderForDescriptor } from "./modelRegistry";
import { CTO_LIVE_REDIRECT_PROVIDERS, providerSupportsLiveRedirect } from "./types/chat";

/** Whether a scout can run on `provider`. */
export function botMayRunOnProvider(provider: string): boolean {
  return providerSupportsLiveRedirect(provider);
}

/**
 * Why a scout can't run on this model, as one plain sentence, or null when it
 * can. An id this build does not know is null too: the home checks it
 * against its own list.
 */
export function botBrainRefusal(modelId: string | null | undefined): string | null {
  const id = modelId?.trim();
  const descriptor = id ? getModelById(id) : null;
  if (!descriptor) return null;
  if (botMayRunOnProvider(resolveChatProviderForDescriptor(descriptor).provider)) return null;
  return `A ${BRAND.BOT_NOUN} runs only on ${fallbackProviderListText(CTO_LIVE_REDIRECT_PROVIDERS)} models, which take a new message mid-turn.`;
}
