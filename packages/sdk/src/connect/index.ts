/**
 * `@daex-dev/sdk/connect`: let an app's users power its AI features with their
 * own ChatGPT or Cursor plan. Sign in once (web, desktop or phone); the app's
 * server keeps the sign-in sealed and renewed, and makes AI calls with it.
 *
 * Server, in three lines:
 *
 *   const vault = createConnectVault({ storage: yourStore, secret: process.env.CONNECT_SECRET });
 *   const handler = createConnectHandler({ vault, appName: "My App", hostId: process.env.CONNECT_HOST_ID, getUserId });
 *   // mount `handler` (Fetch API) or `toNodeListener(handler)` (Node/Express)
 *
 * Page: `createConnectClient` from `@daex-dev/sdk/connect/browser`.
 * Lower level: `startCodexSignIn` / `completeCodexSignIn`, `signInWithCodexOnThisDevice`,
 * `signInWithCursor`, `createConnectAI`.
 */

export { ConnectError, CONNECT_ERROR_CODES, isConnectError } from "./errors.js";
export type { ConnectErrorCode, ConnectErrorDetails } from "./errors.js";

export { CONNECT_PROVIDERS, connectProvider, isConnectProviderId, parseConnectCredential, signInStatus } from "./providers.js";
export type {
  CodexCredential,
  ConnectCredential,
  ConnectEvent,
  ConnectMessage,
  ConnectModel,
  ConnectProviderId,
  ConnectProviderInfo,
  ConnectRequest,
  ConnectSignInStatus,
  CursorCredential,
} from "./providers.js";

export {
  CODEX_DEFAULT_REDIRECT_URI,
  CODEX_SIGN_IN_TTL_MS,
  completeCodexSignIn,
  listCodexModels,
  newCodexHostId,
  refreshCodexCredential,
  revokeCodexCredential,
  startCodexSignIn,
  streamCodexResponse,
} from "./codex.js";
export type { CodexCallOptions, CodexPendingSignIn, StartCodexSignInOptions } from "./codex.js";

export { signInWithCodexOnThisDevice } from "./codexLoopback.js";
export type { CodexDeviceSignInOptions } from "./codexLoopback.js";

export { listCursorModels, provideCursorSdk, signInWithCursor, streamCursorResponse } from "./cursor.js";
export type { CursorSignInOptions } from "./cursor.js";

export { createConnectVault, memoryStorage } from "./vault.js";
export type { ConnectStorage, ConnectVault, ConnectVaultOptions } from "./vault.js";

export { createConnectAI } from "./ai.js";
export type { ConnectAI, ConnectAIOptions, ConnectResponse } from "./ai.js";

export { createConnectHandler } from "./handler.js";
export type { ConnectHandler, ConnectHandlerOptions } from "./handler.js";
export type { ConnectResponseFormat } from "./providers.js";

export { toNodeListener } from "./nodeAdapter.js";
