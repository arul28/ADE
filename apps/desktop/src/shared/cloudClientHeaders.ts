import { CLOUD_PRICING_HEADER, CLOUD_PRICING_VERSION } from "../../../account-directory/src/cloud/pricingHeader";

/**
 * The headers every call from this build to the account server's `/cloud/*`
 * routes carries, from every client: the desktop, the CLI and a computer's
 * brain (`cloudApiClient`, `cloudServerProvider`, the timed wake, the DAEX
 * Free Models relay) and the web client (`webclient/account/client.ts`).
 * `X-ADE-Pricing: 3` says this build knows Pricing v3; a call without it gets
 * the older builds' answer (no `pricing`, no `sponsored` on a paid plan, the
 * old ad rules).
 */
export function cloudClientHeaders(): Record<string, string> {
  return { [CLOUD_PRICING_HEADER]: CLOUD_PRICING_VERSION };
}
