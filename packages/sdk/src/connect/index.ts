/**
 * `@daex-dev/sdk/connect`: let an app's users power its AI features with their
 * own ChatGPT or Cursor plan. Sign in once (web, desktop or phone); the app's
 * server keeps the sign-in sealed and renewed, and makes AI calls with it.
 *
 * Most apps need three things:
 *
 *   const vault = createConnectVault({ storage: yourStore, secret: process.env.CONNECT_SECRET });
 *   const handler = createConnectHandler({ vault, appName: "My App", hostId: process.env.CONNECT_HOST_ID, getUserId });
 *   // mount `handler` (Fetch API) or `toNodeListener(handler)` (Node/Express)
 *
 * and `createConnectClient` from `@daex-dev/sdk/connect/browser` on the page.
 *
 * Server code that calls AI without HTTP: `createConnectAI({ vault }).respond(…)`.
 * Below that, for apps that keep credentials themselves: the sign-in steps
 * (`startCodexSignIn` / `completeCodexSignIn`, `signInWithCodexOnThisDevice`,
 * `signInWithCursor`) and the single calls (`streamCodexResponse`,
 * `streamCursorResponse`), which neither store nor renew anything.
 */

export type {
  CodexCredential,
  ConnectBrowserRequest,
  ConnectCredential,
  ConnectDoneEvent,
  ConnectEvent,
  ConnectMessage,
  ConnectModel,
  ConnectProviderId,
  ConnectProviderInfo,
  ConnectRequest,
  ConnectResponseFormat,
  ConnectSignInStatus,
  CursorCredential,
} from "./types.js";

export { cancelledError, ConnectError, CONNECT_ERROR_CODES, isConnectError } from "./errors.js";
export type { ConnectErrorCode, ConnectErrorDetails } from "./errors.js";

export {
  CONNECT_PROVIDER_IDS,
  CONNECT_PROVIDERS,
  connectProvider,
  isConnectProviderId,
  isCursorUsable,
  parseConnectCredential,
  signInStatus,
} from "./providers.js";

// The everyday server surface.
export { createConnectVault, memoryStorage } from "./vault.js";
export type { ConnectStorage, ConnectVault, ConnectVaultOptions } from "./vault.js";

export { createConnectHandler } from "./handler.js";
export type { ConnectHandler, ConnectHandlerOptions } from "./handler.js";

export { toNodeListener } from "./nodeAdapter.js";
export type { NodeListenerOptions } from "./nodeAdapter.js";

export { createConnectAI } from "./ai.js";
export type { ConnectAI, ConnectAIOptions, ConnectResponse } from "./ai.js";

// ChatGPT (Codex): sign-in steps and single calls.
export {
  callbackParams,
  CODEX_DEFAULT_REDIRECT_URI,
  CODEX_SIGN_IN_TTL_MS,
  completeCodexSignIn,
  newCodexHostId,
  refreshCodexCredential,
  revokeCodexCredential,
  startCodexSignIn,
} from "./codexAuth.js";
export type { CodexCallOptions, CodexPendingSignIn, StartCodexSignInOptions } from "./codexAuth.js";
export { listCodexModels, streamCodexResponse } from "./codexApi.js";
export { signInWithCodexOnThisDevice } from "./codexLoopback.js";
export type { CodexDeviceSignInOptions } from "./codexLoopback.js";

// Cursor: sign-in and single calls.
export { listCursorModels, provideCursorSdk, signInWithCursor, streamCursorResponse } from "./cursor.js";
export type { CursorSignInOptions } from "./cursor.js";
export { createCursorSignIns } from "./cursorSignIns.js";
export type { CursorSignIns, CursorSignInState } from "./cursorSignIns.js";
