/**
 * Cloud computer error codes shared with `apps/desktop/src/shared/codedError.ts`.
 *
 * Kept in its own tiny module (and re-exported from `./contract`) so startup
 * code that handles coded errors does not pull the full cloud API contract
 * into the signed-out web bundle.
 */
export const CLOUD_COMPUTER_MOVING_CODE = "computer_moving";
export const CLOUD_COMPUTER_SLEEPING_CODE = "computer_sleeping";
