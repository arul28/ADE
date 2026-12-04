/**
 * Cloud pricing version header shared with `apps/desktop/src/shared/cloudClientHeaders.ts`.
 *
 * Kept in its own tiny module (and re-exported from `./contract`) so startup
 * code in `webclient/account/client.ts` does not pull the full cloud API
 * contract into the signed-out web bundle.
 */
export const CLOUD_PRICING_HEADER = "X-ADE-Pricing";
export const CLOUD_PRICING_VERSION = "3";
