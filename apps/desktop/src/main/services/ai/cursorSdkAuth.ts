// ---------------------------------------------------------------------------
// Cursor SDK sign-in
//
// Drives Cursor.auth.login() from @cursor/sdk: the browser completes a Cursor
// account login, the SDK mints a named user API key (90 days by default), and
// ADE copies that key into the encrypted apiKeyStore ("cursor") so
// getCursorSdkApiKey / Agent.create keep using ADE's store as source of truth.
//
// This is not a cookie bridge. Cursor.auth.login never transfers browser
// cookies; the minted key is the credential.
// ---------------------------------------------------------------------------

import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { SdkLoginResult } from "@cursor/sdk";
import type { CursorSdkModule } from "./cursorSdkLoader";
import { loadCursorSdk } from "./cursorSdkLoader";
import {
  deleteApiKey,
  getApiKey,
  getCursorApiKeyOrigin,
  markCursorApiKeyOAuthMinted,
  storeApiKey,
} from "./apiKeyStore";
import { openExternalUrl } from "../shared/externalLinks";
import { withDeadline } from "../shared/withTimeout";
import { isCursorAdminApiKey } from "./utils";
import { markFeatureFound } from "../onboarding/featureFound";
import { isCursorProviderSupported } from "../../../shared/providerPlatformSupport";
import type {
  AiProviderCredentialSource,
  CursorSdkAuthEvent,
  CursorSdkAuthStatus,
  CursorSdkLoginResult,
} from "../../../shared/types/config";
import { BRAND } from "../../../shared/brand";

export type { CursorSdkAuthEvent, CursorSdkAuthStatus, CursorSdkLoginResult };

const CURSOR_LOGIN_API_KEY_NAME = BRAND.NAME;

export type CursorSdkAuthSnapshot = {
  storeUnavailable: boolean;
  adeKeyPresent: boolean;
  envKeyPresent: boolean;
  adminEnvKeyPresent: boolean;
  credentialSource?: Extract<
    AiProviderCredentialSource,
    "cursor-oauth" | "cursor-api-key-store" | "cursor-env" | "cursor-admin-env"
  >;
  sdkLoggedIn: boolean;
  email?: string;
  apiKeyExpiresAtMs?: number;
};

type StoredSdkCredentialsLike = {
  apiKey?: string;
  email?: string;
  apiKeyExpiresAtMs?: number;
};

type CursorSdkAuthHooks = {
  loadSdk(): Promise<CursorSdkModule>;
  openLoginUrl(url: string): Promise<void>;
  storeKey(provider: string, key: string): void;
  deleteKey(provider: string): void;
  getKey(provider: string): string | null;
  markOAuthMinted(): void;
  getOrigin(): "oauth" | "pasted" | null;
  loadSdkStoredCredentials(sdk: CursorSdkModule): Promise<StoredSdkCredentialsLike | undefined>;
  readStoredCredentials(): Promise<StoredSdkCredentialsLike | undefined>;
};

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isAbortError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const name = "name" in error ? String((error as { name?: unknown }).name ?? "") : "";
  const message = errorMessage(error);
  return name === "AbortError"
    || name === "AuthenticationError"
    || /abort(ed)?/i.test(message)
    || /cancel(led)?/i.test(message);
}

async function defaultLoadSdkStoredCredentials(
  sdk: CursorSdkModule,
): Promise<StoredSdkCredentialsLike | undefined> {
  try {
    const store = new sdk.FileCredentialStore();
    return await store.load();
  } catch {
    return undefined;
  }
}

/**
 * The SDK's record check (`parseStoredSdkCredentials` in @cursor/sdk 1.0.36,
 * dist/esm credential-store): a record it would not accept reads as signed out.
 * The "file reader parity" tests in cursorSdkAuth.test.ts run the pinned SDK over
 * the same files, so an SDK upgrade that changes this check fails there.
 */
function parseStoredSdkCredentials(value: unknown): StoredSdkCredentialsLike | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const record = value as Record<string, unknown>;
  const valid = record.version === 1
    && typeof record.backendUrl === "string"
    && typeof record.apiKey === "string"
    && typeof record.createdAtMs === "number"
    && (record.apiKeyExpiresAtMs === undefined || typeof record.apiKeyExpiresAtMs === "number")
    && (record.email === undefined || typeof record.email === "string");
  return valid ? (record as StoredSdkCredentialsLike) : undefined;
}

/**
 * What `FileCredentialStore.load()` returns for ~/.cursor/sdk/auth.json, read
 * without importing @cursor/sdk. Same platform gate as loadCursorSdk, so an
 * unsupported host still reads as signed out.
 */
async function readSdkStoredCredentials(): Promise<StoredSdkCredentialsLike | undefined> {
  if (!isCursorProviderSupported(process.platform, process.arch)) return undefined;
  try {
    const text = await readFile(join(homedir(), ".cursor", "sdk", "auth.json"), "utf8");
    return parseStoredSdkCredentials(JSON.parse(text));
  } catch {
    return undefined;
  }
}

const defaultHooks: CursorSdkAuthHooks = {
  loadSdk: loadCursorSdk,
  openLoginUrl: openExternalUrl,
  storeKey: storeApiKey,
  deleteKey: deleteApiKey,
  getKey: getApiKey,
  markOAuthMinted: markCursorApiKeyOAuthMinted,
  getOrigin: getCursorApiKeyOrigin,
  loadSdkStoredCredentials: defaultLoadSdkStoredCredentials,
  readStoredCredentials: readSdkStoredCredentials,
};

let hooks: CursorSdkAuthHooks = { ...defaultHooks };

type StatusListener = (event: CursorSdkAuthEvent) => void;
const statusListeners = new Set<StatusListener>();

type ActiveLogin = {
  abort: AbortController;
  loginUrl?: string;
};
let activeLogin: ActiveLogin | null = null;

export function addCursorSdkAuthStatusListener(listener: StatusListener): () => void {
  statusListeners.add(listener);
  return () => {
    statusListeners.delete(listener);
  };
}

function emit(event: CursorSdkAuthEvent): void {
  for (const listener of statusListeners) {
    try {
      listener(event);
    } catch {
      // A broken sink must not break the flow or starve other listeners.
    }
  }
}

function readAdeCursorKey(): string | null {
  try {
    const stored = hooks.getKey("cursor")?.trim();
    return stored || null;
  } catch {
    return null;
  }
}

function credentialSourceFrom(
  adeKeyPresent: boolean,
  origin: "oauth" | "pasted" | null,
  sdkLoggedIn: boolean,
  sdkKeyMatchesAde: boolean,
  envKeyPresent: boolean,
  adminEnvKeyPresent: boolean,
): CursorSdkAuthSnapshot["credentialSource"] {
  if (adeKeyPresent) {
    if (origin === "oauth" || (origin !== "pasted" && sdkLoggedIn && sdkKeyMatchesAde)) {
      return "cursor-oauth";
    }
    return "cursor-api-key-store";
  }
  if (envKeyPresent) return "cursor-env";
  if (adminEnvKeyPresent) return "cursor-admin-env";
  return undefined;
}

/**
 * Combine the SDK sign-in record (the file Cursor.auth.status() reads) with
 * ADE's encrypted store. Agent.create still resolves the key from ADE store
 * then CURSOR_API_KEY — never from ~/.cursor/sdk/auth.json alone.
 */
export async function getCursorSdkAuthSnapshot(): Promise<CursorSdkAuthSnapshot> {
  let storeUnavailable = false;
  let adeKey: string | null = null;
  try {
    adeKey = readAdeCursorKey();
  } catch {
    storeUnavailable = true;
  }
  const envKey = process.env.CURSOR_API_KEY?.trim() ?? "";
  const adminEnvKey = process.env.CURSOR_ADMIN_API_KEY?.trim() ?? "";
  const envKeyPresent = Boolean(envKey);
  const adminEnvKeyPresent = Boolean(adminEnvKey);

  // Reading the file here, not through the SDK, keeps the SDK's ESM import off
  // the main thread at launch. Missing, unreadable or unsupported reads as
  // signed out, and ADE store/env still decide whether chat can run.
  const sdkStored = await hooks.readStoredCredentials();
  const sdkStoredKey = sdkStored?.apiKey?.trim() || undefined;
  // Cursor.auth.status() (@cursor/sdk 1.0.36) is signed out with no record, or with a
  // key at or past its expiry. The parity tests pin this boundary too.
  const sdkLoggedIn = sdkStored !== undefined
    && (sdkStored.apiKeyExpiresAtMs === undefined || sdkStored.apiKeyExpiresAtMs > Date.now());
  const adeKeyPresent = Boolean(adeKey);
  const sdkKeyMatchesAde = Boolean(adeKey && sdkStoredKey && adeKey === sdkStoredKey);
  const origin = hooks.getOrigin();
  const email = sdkLoggedIn ? sdkStored?.email?.trim() || undefined : undefined;
  const apiKeyExpiresAtMs = sdkLoggedIn ? sdkStored?.apiKeyExpiresAtMs : undefined;

  return {
    storeUnavailable,
    adeKeyPresent,
    envKeyPresent,
    adminEnvKeyPresent,
    credentialSource: credentialSourceFrom(
      adeKeyPresent,
      origin,
      sdkLoggedIn,
      sdkKeyMatchesAde,
      envKeyPresent,
      adminEnvKeyPresent && isCursorAdminApiKey(adminEnvKey),
    ),
    sdkLoggedIn,
    ...(email ? { email } : {}),
    ...(apiKeyExpiresAtMs != null ? { apiKeyExpiresAtMs } : {}),
  };
}

export async function getCursorSdkAuthStatus(): Promise<CursorSdkAuthStatus> {
  const snapshot = await getCursorSdkAuthSnapshot();
  return {
    sdkStatus: snapshot.sdkLoggedIn ? "logged-in" : "logged-out",
    ...(snapshot.email ? { email: snapshot.email } : {}),
    ...(snapshot.apiKeyExpiresAtMs != null ? { apiKeyExpiresAtMs: snapshot.apiKeyExpiresAtMs } : {}),
    adeKeyPresent: snapshot.adeKeyPresent,
    ...(snapshot.credentialSource ? { credentialSource: snapshot.credentialSource } : {}),
    loginInProgress: activeLogin != null,
    ...(activeLogin?.loginUrl ? { loginUrl: activeLogin.loginUrl } : {}),
  };
}

function persistMintedKey(result: SdkLoginResult): void {
  const minted = result.apiKey.trim();
  if (!minted) {
    throw new Error("Cursor sign-in did not return an API key.");
  }
  hooks.storeKey("cursor", minted);
  hooks.markOAuthMinted();
}

/**
 * How long ADE waits on one Cursor sign-in before it ends it. Cursor's own
 * browser handshake polls for about this long but has been seen to keep going
 * past it, until the 21-minute IPC deadline (`CURSOR_LOGIN_IPC_TIMEOUT_MS`)
 * failed the call with no word for the user. Ending it here, under that
 * deadline, answers "timed out, try again" and frees the login slot.
 */
export const CURSOR_LOGIN_CUTOFF_MS = 20 * 60_000;
const CURSOR_LOGIN_TIMED_OUT_MESSAGE = "Cursor sign-in timed out. Start it again and finish it in the browser.";

export async function loginCursorSdk(): Promise<CursorSdkLoginResult> {
  if (activeLogin) {
    activeLogin.abort.abort();
    activeLogin = null;
  }

  const abort = new AbortController();
  const flow: ActiveLogin = { abort };
  activeLogin = flow;
  emit({ providerId: "cursor", state: "pending" });

  let timedOut = false;
  // A flow that timed out, was cancelled or was replaced is over: an SDK that
  // keeps calling back must not open a browser or announce a new link for it.
  const flowEnded = (): boolean => activeLogin !== flow || timedOut || abort.signal.aborted;
  try {
    // Rejects at the cutoff even if the SDK ignores the abort and never settles.
    const result = await withDeadline(
      (async () => {
        const sdk = await hooks.loadSdk();
        return sdk.Cursor.auth.login({
          apiKeyName: CURSOR_LOGIN_API_KEY_NAME,
          signal: abort.signal,
          // Electron's opener (Launch Services on macOS, shell.openExternal on
          // Windows/Linux) rather than the SDK's process-spawn default, so SSH
          // sessions and Windows hosts open the same way ADE opens other URLs.
          openBrowser: (url) => {
            if (flowEnded()) return;
            void hooks.openLoginUrl(url).catch(() => {
              // URL is still delivered via onLoginUrl / the renderer event.
            });
          },
          onLoginUrl: (url) => {
            const trimmed = url.trim();
            if (!trimmed || flowEnded()) return;
            flow.loginUrl = trimmed;
            emit({ providerId: "cursor", state: "pending", url: trimmed });
          },
        });
      })(),
      CURSOR_LOGIN_CUTOFF_MS,
      () => {
        timedOut = true;
        abort.abort();
        return new Error(CURSOR_LOGIN_TIMED_OUT_MESSAGE);
      },
    );
    if (activeLogin !== flow) {
      return { ok: false, error: "Cursor sign-in was replaced by a newer attempt." };
    }
    persistMintedKey(result);
    const email = result.email?.trim() || undefined;
    emit({
      providerId: "cursor",
      state: "success",
      ...(email ? { email } : {}),
    });
    // Cursor's cloud agents show in the top bar once it is connected.
    markFeatureFound("cloud-agents");
    return {
      ok: true,
      ...(email ? { email } : {}),
      apiKeyExpiresAtMs: result.apiKeyExpiresAtMs,
    };
  } catch (error) {
    if (activeLogin !== flow) {
      return { ok: false, error: "Cursor sign-in was replaced by a newer attempt." };
    }
    if (timedOut) {
      emit({ providerId: "cursor", state: "error", error: CURSOR_LOGIN_TIMED_OUT_MESSAGE });
      return { ok: false, error: CURSOR_LOGIN_TIMED_OUT_MESSAGE };
    }
    if (abort.signal.aborted || isAbortError(error)) {
      emit({ providerId: "cursor", state: "cancelled" });
      return { ok: false, error: "Cursor sign-in was cancelled." };
    }
    const message = errorMessage(error) || "Cursor sign-in failed.";
    emit({ providerId: "cursor", state: "error", error: message });
    return { ok: false, error: message };
  } finally {
    if (activeLogin === flow) activeLogin = null;
  }
}

export function cancelCursorSdkLogin(): void {
  if (!activeLogin) return;
  activeLogin.abort.abort();
}

/**
 * Cursor.auth.logout() plus ADE store cleanup: delete the stored cursor key
 * only when it is the OAuth-minted one. A key the user pasted afterwards is kept.
 */
export async function logoutCursorSdk(): Promise<{ ok: true } | { ok: false; error: string }> {
  cancelCursorSdkLogin();
  const adeKey = readAdeCursorKey();
  const origin = hooks.getOrigin();
  let sdkStoredKey: string | undefined;
  try {
    const sdk = await hooks.loadSdk();
    const stored = await hooks.loadSdkStoredCredentials(sdk);
    sdkStoredKey = stored?.apiKey?.trim() || undefined;
    await sdk.Cursor.auth.logout();
  } catch (error) {
    const message = errorMessage(error) || "Cursor sign-out failed.";
    emit({ providerId: "cursor", state: "error", error: message });
    return { ok: false, error: message };
  }

  const sdkKeyMatchesAde = Boolean(adeKey && sdkStoredKey && adeKey === sdkStoredKey);
  const deleteAdeKey = Boolean(adeKey) && (
    origin === "oauth"
    || (origin !== "pasted" && sdkKeyMatchesAde)
  );
  if (deleteAdeKey) {
    try {
      hooks.deleteKey("cursor");
    } catch (error) {
      const message = errorMessage(error) || `Could not remove the Cursor API key from ${BRAND.NAME}.`;
      emit({ providerId: "cursor", state: "error", error: message });
      return { ok: false, error: message };
    }
  }
  emit({ providerId: "cursor", state: "logged-out" });
  return { ok: true };
}

export function __setCursorSdkAuthHooksForTests(next: Partial<CursorSdkAuthHooks>): void {
  hooks = { ...defaultHooks, ...next };
}

export function __resetCursorSdkAuthForTests(): void {
  hooks = { ...defaultHooks };
  activeLogin = null;
  statusListeners.clear();
}
