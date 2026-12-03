/**
 * DAEX Scouts: which models a scout can run on, in words.
 *
 * The gate itself is `providerSupportsLiveRedirect` (`CTO_LIVE_REDIRECT_PROVIDERS`
 * minus `SCOUT_UNSUPPORTED_PROVIDERS`): every scout model picker filters by
 * it, and every home refuses or drops a pick outside it (a stored one falls
 * back to the home's default model). These are the sentences a screen and
 * the CLI show for a model outside it. Pure; runs everywhere.
 */
import { BRAND } from "./brand";
import { fallbackProviderListText } from "./chatFallbackChain";
import { getModelById, resolveChatProviderForDescriptor } from "./modelRegistry";
import { providerDisplayLabel } from "./pendingInputLabels";
import { CTO_LIVE_REDIRECT_PROVIDERS, providerSupportsLiveRedirect, SCOUT_UNSUPPORTED_PROVIDERS } from "./types/chat";
import type { ProviderId } from "./providerCapabilities";

/**
 * Why a scout can't run on this model, as one plain sentence, or null when it
 * can. An id this build does not know is null too: the home checks it against
 * its own list.
 */
export function botBrainRefusal(modelId: string | null | undefined): string | null {
  const id = modelId?.trim();
  const descriptor = id ? getModelById(id) : null;
  if (!descriptor) return null;
  const provider = resolveChatProviderForDescriptor(descriptor).provider;
  if (providerSupportsLiveRedirect(provider)) return null;
  const label = providerDisplayLabel(provider, provider);
  const reason = SCOUT_UNSUPPORTED_PROVIDERS[provider as ProviderId];
  return reason
    ? `${BRAND.BOTS_NAME} can't run on ${label} yet: ${reason}.`
    : `${BRAND.BOTS_NAME} run only on ${fallbackProviderListText(CTO_LIVE_REDIRECT_PROVIDERS)} models, which take a new message mid-turn.`;
}

/**
 * What a screen shows for a scout whose stored model (`bot.brain`) its home
 * won't run, or null when the stored model is fine: the scout keeps working
 * on its home's default model until the person picks another.
 */
export function botBrainNotice(brain: { modelId?: string | null } | null | undefined): string | null {
  const refusal = botBrainRefusal(brain?.modelId);
  return refusal ? `${refusal} It uses its home's default model until you pick another.` : null;
}
