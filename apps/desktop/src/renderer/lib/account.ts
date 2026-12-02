import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import type {
  AdeAccountMachine,
  AdeAccountMachinesResult,
  AdeAccountProvider,
  AdeAccountSessionState,
  AdeAccountStatus,
} from "../../shared/types";
import { BRAND } from "../../shared/brand";

// ---------------------------------------------------------------------------
// Machine-owned ADE account (Clerk identity) — renderer helpers.
//
// One cached status shared across the always-mounted sidebar avatar and the
// Account page, plus a tiny event bus so a sign-in / sign-out in one surface
// refreshes the other without a round-trip storm. All calls degrade quietly
// when the bridge is missing (web-client mock, older preload).
// ---------------------------------------------------------------------------

export const SIGNED_OUT_ACCOUNT: AdeAccountStatus = {
  signedIn: false,
  userId: null,
  email: null,
  name: null,
  expiresAt: null,
  provider: null,
  imageUrl: null,
  configured: undefined,
};

const STATUS_TTL_MS = 15_000;

let cachedStatus: { value: AdeAccountStatus; fetchedAtMs: number } | null = null;
let inFlight: Promise<AdeAccountStatus> | null = null;
let fetchSerial = 0;
const listeners = new Set<(status: AdeAccountStatus) => void>();

function accountApi() {
  return (window.ade as typeof window.ade & {
    account?: {
      status: () => Promise<AdeAccountStatus>;
      startLogin: () => Promise<{ sessionId: string; authorizeUrl: string; expiresAt: string }>;
      pollLogin: (args: { sessionId: string }) => Promise<{
        status: "pending" | "signed_in" | "expired" | "error";
        message: string | null;
        authStatus: AdeAccountStatus;
      }>;
      cancelLogin: (args: { sessionId: string }) => Promise<AdeAccountStatus>;
      signOut: () => Promise<AdeAccountStatus>;
      listMachines: () => Promise<AdeAccountMachinesResult>;
    };
  })?.account;
}

function emit(status: AdeAccountStatus): void {
  // Another account (or none): its machine list is not this one's.
  const accountOf = (value: AdeAccountStatus | undefined) => (value?.signedIn ? value.userId : null);
  if (cachedStatus && accountOf(cachedStatus.value) !== accountOf(status)) {
    cachedMachines = null;
    // A read that started for the other account must not fill the list.
    machinesInFlight = null;
    machinesAccountGeneration += 1;
  }
  cachedStatus = { value: status, fetchedAtMs: Date.now() };
  for (const listener of listeners) {
    try {
      listener(status);
    } catch {
      // A broken subscriber must not stop the rest from updating.
    }
  }
}

/**
 * A status that only says "signed out" because the stored session could not be
 * READ. Signing out is an explicit user action and a durable state; a failed
 * decrypt is neither. On Windows the OS-bound credential key is unwrapped by a
 * PowerShell/DPAPI helper that can transiently time out under load, which is
 * how a machine that never signed out ends up rendering as signed out.
 */
function isUnreadableSession(status: AdeAccountStatus): boolean {
  return accountSessionState(status) === "unreadable";
}

/**
 * The one place the renderer decides which of the four states a status is in.
 * Prefers the daemon's own `sessionState`; older runtimes only report the read
 * state, and anything that reports neither is a plain sign-out.
 */
export function accountSessionState(status: AdeAccountStatus): AdeAccountSessionState {
  if (status.signedIn) return "active";
  if (status.sessionState && status.sessionState !== "active") return status.sessionState;
  return status.sessionReadState === "unreadable" ? "unreadable" : "signed_out";
}

/**
 * Every string a session state is allowed to render, in one table. Four
 * parallel switches over the same four states drift one case at a time; a
 * single record makes a missing state a type error and puts the copy for one
 * state on one line, where it can be read as a set.
 *
 * - `notice`: the one line each signed-out state shows. "unreadable" never
 *   invites a fresh sign-in: a new session overwrites the stored one, so a user
 *   who signs in to escape a bad read throws away the session that was fine.
 * - `title`: the header line (Connections panel account header).
 * - `shortLabel`: the compact sidebar label, only used when there is no
 *   name/email/login to show — hence the generic "Account" for `active`.
 * - `connectionsSubtitle`: the Connections panel's second line; for `active` it
 *   is the fallback used when the account has no email to show.
 * - `banner`: the permanent shell bar ADE shows on every surface while the
 *   account is not usable. It is deliberately not dismissable, so the only way
 *   to clear it is to resolve it. `unreadable` offers repair instead of
 *   sign-in, for the same reason `notice` does: a fresh sign-in overwrites a
 *   stored session that was only unreadable.
 * - `gate`: what the launch gate does for this state. `required` has no
 *   pass-through, because ADE requires an account from the first run.
 *   `recoverable` always offers one, because the user already had a session
 *   and their local work must never be blocked.
 */
const ACCOUNT_SESSION_LABELS: Record<
  AdeAccountSessionState,
  {
    notice: string | null;
    title: string;
    shortLabel: string;
    connectionsSubtitle: string;
    connectionsAction: string;
    connectionsActionAria: string;
    banner: { title: string; detail: string; action: string } | null;
    gate: AccountGateMode;
  }
> = {
  active: {
    notice: null,
    title: `Signed in to ${BRAND.NAME}`,
    shortLabel: "Account",
    connectionsSubtitle: "Manage your account",
    connectionsAction: "Account settings",
    connectionsActionAria: "Account settings",
    banner: null,
    gate: "none",
  },
  signed_out: {
    notice: null,
    title: "Signed out",
    shortLabel: "Signed out",
    connectionsSubtitle: "Sign in to easily connect your machines",
    connectionsAction: "Sign in",
    connectionsActionAria: `Sign in to ${BRAND.NAME}`,
    banner: {
      title: `Signed out of ${BRAND.NAME}`,
      detail: "Your settings and secrets are not syncing to this computer.",
      action: "Sign in",
    },
    gate: "required",
  },
  expired: {
    notice: `Your ${BRAND.NAME} sign-in expired — sign in again.`,
    title: "Signed out",
    shortLabel: "Signed out",
    connectionsSubtitle: "Sign in to easily connect your machines",
    connectionsAction: "Sign in",
    connectionsActionAria: `Sign in to ${BRAND.NAME}`,
    banner: {
      title: `Your ${BRAND.NAME} sign-in expired`,
      detail: "Your settings and secrets are not syncing to this computer.",
      action: "Sign in",
    },
    gate: "recoverable",
  },
  unreadable: {
    notice:
      "Can't read your sign-in right now — your session is still there. Try Repair before signing in again.",
    title: "Can't read your sign-in",
    shortLabel: "Sign-in unavailable",
    connectionsSubtitle: "Your session is still there — open your account to fix it",
    connectionsAction: "Fix sign-in",
    connectionsActionAria: "Fix your sign-in",
    banner: {
      title: `${BRAND.NAME} can't read your sign-in`,
      detail: "Your session is still there. Repair it before you sign in again.",
      action: "Repair",
    },
    gate: "recoverable",
  },
};

/**
 * What the launch gate does for one session state.
 *
 * `required` — no session has ever existed on this computer. ADE requires an
 * account, so there is nothing to pass through to.
 * `recoverable` — a session existed and something happened to it. The gate
 * always offers a pass-through, because local work must never be blocked.
 */
export type AccountGateMode = "none" | "required" | "recoverable";

export function accountGateMode(status: AdeAccountStatus): AccountGateMode {
  return ACCOUNT_SESSION_LABELS[accountSessionState(status)].gate;
}

/**
 * The permanent shell bar's copy, or `null` when the account is usable.
 * Every surface reads this, so the four states cannot drift apart.
 */
export function accountSessionBanner(
  state: AdeAccountSessionState,
): { title: string; detail: string; action: string } | null {
  return ACCOUNT_SESSION_LABELS[state].banner;
}

export function accountSessionNotice(state: AdeAccountSessionState): string | null {
  return ACCOUNT_SESSION_LABELS[state].notice;
}

export function accountSessionTitle(state: AdeAccountSessionState): string {
  return ACCOUNT_SESSION_LABELS[state].title;
}

export function accountSessionShortLabel(state: AdeAccountSessionState): string {
  return ACCOUNT_SESSION_LABELS[state].shortLabel;
}

export function accountSessionConnectionsSubtitle(state: AdeAccountSessionState): string {
  return ACCOUNT_SESSION_LABELS[state].connectionsSubtitle;
}

export function accountSessionConnectionsAction(state: AdeAccountSessionState): string {
  return ACCOUNT_SESSION_LABELS[state].connectionsAction;
}

export function accountSessionConnectionsActionAria(state: AdeAccountSessionState): string {
  return ACCOUNT_SESSION_LABELS[state].connectionsActionAria;
}

export async function fetchAccountStatus(options?: { force?: boolean }): Promise<AdeAccountStatus> {
  const api = accountApi();
  if (!api?.status) return SIGNED_OUT_ACCOUNT;
  if (
    !options?.force &&
    cachedStatus &&
    Date.now() - cachedStatus.fetchedAtMs < STATUS_TTL_MS
  ) {
    return cachedStatus.value;
  }
  if (!options?.force && inFlight) return inFlight;
  const serial = ++fetchSerial;
  inFlight = api
    .status()
    .then((status) => {
      const normalized = status ?? SIGNED_OUT_ACCOUNT;
      // Hold the last known identity across an unreadable read instead of
      // flashing the whole app to signed-out. The next successful read wins,
      // and a real sign-out reports "missing", which is never retained.
      const previous = cachedStatus?.value;
      if (isUnreadableSession(normalized) && previous?.signedIn) return previous;
      if (serial === fetchSerial) emit(normalized);
      return normalized;
    })
    // A failed status call is an unknown state, not a signed-out one. Only
    // fabricate SIGNED_OUT_ACCOUNT when nothing was ever known.
    .catch(() => cachedStatus?.value ?? SIGNED_OUT_ACCOUNT)
    .finally(() => {
      if (serial === fetchSerial) inFlight = null;
    });
  return inFlight;
}

// ---------------------------------------------------------------------------
// Account machines — one shared, cached list.
//
// The Connections popover unmounts every time it closes, so a per-component
// fetch starts from nothing on each open: one slow or failed cold call (token
// refresh + first request to the directory Worker) rendered "we couldn't load
// your account computers" and an empty machine list, while the Account page —
// same data, warm — listed them correctly. Keep the last GOOD list here so a
// later failure degrades to slightly stale instead of to nothing.
// ---------------------------------------------------------------------------

const MACHINES_TTL_MS = 15_000;
const UNAVAILABLE_MACHINES: AdeAccountMachinesResult = {
  state: "unavailable",
  machines: [],
  message: null,
};

let cachedMachines: { value: AdeAccountMachinesResult; fetchedAtMs: number } | null = null;
let machinesInFlight: Promise<AdeAccountMachinesResult> | null = null;
/** Moves when the signed-in account changes; a read from an older one keeps nothing. */
let machinesAccountGeneration = 0;

const machinesListeners = new Set<(machines: readonly AdeAccountMachine[]) => void>();

/**
 * Runs with every good account machine list this window reads or is handed,
 * so a store that follows one field of it (a machine updating) needs no read
 * of its own. Answers the unsubscribe.
 */
export function onAccountMachinesRead(listener: (machines: readonly AdeAccountMachine[]) => void): () => void {
  machinesListeners.add(listener);
  return () => machinesListeners.delete(listener);
}

/** The last good machine list, when one is held; for a store that starts after it was read. */
export function cachedAccountMachinesNow(): readonly AdeAccountMachine[] | null {
  return cachedMachines?.value.machines ?? null;
}

/** When the held machine list was read (`cachedAccountMachinesNow`); null with none held. */
export function cachedAccountMachinesReadAtMs(): number | null {
  return cachedMachines?.fetchedAtMs ?? null;
}

function noteMachinesRead(result: AdeAccountMachinesResult): void {
  for (const listener of machinesListeners) {
    try {
      listener(result.machines);
    } catch {
      // A broken subscriber must not stop the rest.
    }
  }
}

/** Remember a list fetched elsewhere (the Account page) so the panel opens warm. */
export function publishAccountMachines(result: AdeAccountMachinesResult): void {
  if (result.state !== "ok") return;
  cachedMachines = { value: result, fetchedAtMs: Date.now() };
  noteMachinesRead(result);
}

/** Drop the cache after a mutation (remove/rename) so the next read is authoritative. */
export function invalidateAccountMachines(): void {
  cachedMachines = null;
}

export async function fetchAccountMachines(
  options?: { force?: boolean },
): Promise<AdeAccountMachinesResult> {
  const api = accountApi();
  if (!api?.listMachines) return UNAVAILABLE_MACHINES;
  if (
    !options?.force
    && cachedMachines
    && Date.now() - cachedMachines.fetchedAtMs < MACHINES_TTL_MS
  ) {
    return cachedMachines.value;
  }
  if (machinesInFlight) return machinesInFlight;
  // A failed refresh must never turn a known list into "no computers yet" —
  // that reads as a fact about the account, and it is only a fact about this
  // one request. Signed out is different: it IS authoritative, so it wins.
  const generation = machinesAccountGeneration;
  const settle = (result: AdeAccountMachinesResult): AdeAccountMachinesResult => {
    if (generation !== machinesAccountGeneration) return result;
    if (result.state === "ok") {
      cachedMachines = { value: result, fetchedAtMs: Date.now() };
      noteMachinesRead(result);
      return result;
    }
    if (result.state === "signed_out") {
      cachedMachines = null;
      return result;
    }
    return cachedMachines?.value ?? result;
  };
  machinesInFlight = api
    .listMachines()
    .then((result) => settle(result ?? UNAVAILABLE_MACHINES))
    .catch(() => settle(UNAVAILABLE_MACHINES))
    .finally(() => {
      if (generation === machinesAccountGeneration) machinesInFlight = null;
    });
  return machinesInFlight;
}

/** Push a freshly-known status to every subscriber (after sign-in / sign-out). */
export function publishAccountStatus(status: AdeAccountStatus): void {
  fetchSerial += 1; // Supersede any in-flight status fetch so it cannot overwrite this.
  inFlight = null;
  emit(status);
}

export function subscribeAccountStatus(cb: (status: AdeAccountStatus) => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

function subscribeAccountUserId(onChange: () => void): () => void {
  return subscribeAccountStatus(() => onChange());
}

function accountUserIdNow(): string | null {
  return cachedStatus?.value.signedIn ? cachedStatus.value.userId ?? null : null;
}

/**
 * The signed-in account's user id as the shared status last said; null until
 * a status names one, and while signed out. It reads nothing itself: the
 * always-mounted account surfaces keep the status current.
 */
export function useAccountUserId(): string | null {
  return useSyncExternalStore(subscribeAccountUserId, accountUserIdNow, accountUserIdNow);
}

/**
 * Shared account-status hook. Reads the cache immediately, refreshes on mount +
 * window focus, and stays in sync with sign-in / sign-out from other surfaces.
 */
export function useAccountStatus(): {
  status: AdeAccountStatus;
  loading: boolean;
  refresh: () => Promise<AdeAccountStatus>;
} {
  const [status, setStatus] = useState<AdeAccountStatus>(
    () => cachedStatus?.value ?? SIGNED_OUT_ACCOUNT,
  );
  const [loading, setLoading] = useState(cachedStatus == null);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      return await fetchAccountStatus({ force: true });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const unsubscribe = subscribeAccountStatus(setStatus);
    void fetchAccountStatus().then(setStatus).finally(() => setLoading(false));
    const onFocus = () => void fetchAccountStatus({ force: true });
    window.addEventListener("focus", onFocus);
    return () => {
      unsubscribe();
      window.removeEventListener("focus", onFocus);
    };
  }, []);

  return { status, loading, refresh };
}

// ---------------------------------------------------------------------------
// Presentation helpers — provider accent, monogram, avatar image resolution.
// ---------------------------------------------------------------------------

/**
 * A subtle, provider-tinted accent for the avatar ring. Provider-aware when the
 * daemon reports a provider; otherwise a low-confidence hint from the email
 * domain or a connected GitHub identity, falling back to the ADE accent. Used
 * only for an unlabeled tint — provider *labels* use `knownProvider` so we
 * never assert a provider we cannot verify.
 */
const PROVIDER_TINTS: Record<AdeAccountProvider, string> = {
  github: "#8b949e", // graphite
  google: "#4285f4",
  apple: "#a1a1a8", // silver
  email: "var(--color-accent)",
};

export function providerLabel(provider: AdeAccountProvider): string {
  switch (provider) {
    case "github":
      return "GitHub";
    case "google":
      return "Google";
    case "apple":
      return "Apple";
    case "email":
      return "Email";
  }
}

/** The provider we can *state* — only when the daemon reports it. */
export function knownProvider(status: AdeAccountStatus): AdeAccountProvider | null {
  return status.provider ?? null;
}

function inferProviderHint(
  status: AdeAccountStatus,
  githubConnected: boolean,
): AdeAccountProvider | null {
  if (status.provider) return status.provider;
  const domain = status.email?.split("@")[1]?.toLowerCase() ?? "";
  if (domain === "gmail.com" || domain === "googlemail.com") return "google";
  if (domain === "icloud.com" || domain === "me.com" || domain === "mac.com") {
    return "apple";
  }
  if (githubConnected) return "github";
  return null;
}

export function providerTint(
  status: AdeAccountStatus,
  githubConnected: boolean,
): string {
  const provider = inferProviderHint(status, githubConnected);
  return provider ? PROVIDER_TINTS[provider] : "var(--color-accent)";
}

/** Two-letter (or one-letter) monogram from the account name, else email. */
export function accountInitials(status: AdeAccountStatus): string {
  const name = status.name?.trim();
  if (name) {
    const parts = name.split(/\s+/).filter(Boolean);
    if (parts.length >= 2) {
      return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
    }
    if (parts[0].length >= 2) return parts[0].slice(0, 2).toUpperCase();
    return parts[0][0].toUpperCase();
  }
  const email = status.email?.trim();
  if (email) return email[0].toUpperCase();
  return "?";
}

/**
 * The avatar image URL, following the spec fallback chain: account image →
 * current GitHub-creds image → none (caller renders the monogram).
 */
export function accountAvatarImage(
  status: AdeAccountStatus,
  githubLogin: string | null | undefined,
): string | null {
  // Repository credentials and ADE account identity are separate trust
  // boundaries. A connected GitHub CLI session must never make a signed-out
  // ADE surface look authenticated.
  if (!status.signedIn) return null;
  if (status.imageUrl) return status.imageUrl;
  if (githubLogin) {
    return `https://github.com/${encodeURIComponent(githubLogin)}.png?size=64`;
  }
  return null;
}

/** A short "signed in with X" descriptor for the account header, honest by default. */
export function accountProviderCaption(status: AdeAccountStatus): string | null {
  const provider = knownProvider(status);
  return provider ? `Signed in with ${providerLabel(provider)}` : null;
}

export type {
  AdeAccountMachine,
  AdeAccountMachinesResult,
  AdeAccountSessionState,
  AdeAccountStatus,
};
