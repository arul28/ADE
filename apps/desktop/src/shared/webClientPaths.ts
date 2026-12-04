/**
 * Hosted web sign-in route paths.
 *
 * Kept separate from `webClientUrl.ts` (which imports `deeplinks.ts` for link
 * building) so the signed-out boot shell does not pull the full deeplink parser
 * into the entry chunk.
 */
export const WEB_CLIENT_SIGN_IN_PATH = "/sign-in";
export const WEB_CLIENT_SIGN_IN_RETURN_PATH = "/sign-in/return";
