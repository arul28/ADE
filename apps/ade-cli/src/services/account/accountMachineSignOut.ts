import fs from "node:fs";
import path from "node:path";
import { ACCOUNT_MACHINE_KEY_HEADER } from "../../../../desktop/src/shared/accountDirectory";
import { resolveMachineAdeLayout } from "../projects/machineLayout";
import type { ProductAnalyticsCapture } from "../../../../desktop/src/shared/types/productAnalytics";

/**
 * "Remove from account" signs a computer out. Two halves live here:
 *
 * - Every request this computer makes to the account server and the push
 *   relay names it with `X-ADE-Machine-Key`, so a computer removed from the
 *   account is told so (`403 machine_signed_out`) on whatever it asks next.
 * - Whoever sees that answer reports it here, and the brain (the one process
 *   that installs a handler) signs this computer out with the reason.
 *
 * Only a definitive answer may trigger a sign-out: `machine_signed_out`, or a
 * refusal whose body says `signOut: true`. A 401, a 5xx, a timeout, or a plain
 * `machine_revoked` never does, because a wrong sign-out locks the owner out
 * of a computer that is still theirs.
 */

const MACHINE_KEY_CACHE_MS = 60_000;
let cachedMachineKey: { secretsDir: string; value: string | null; at: number } | null = null;

/**
 * This computer's account machine key (the directory's key for it), read from
 * the identity file every DAEX process on this computer shares. Cached for a
 * minute: it changes only on a rare key rotation. Read-only on purpose: the
 * brain's identity store mints and repairs the file, never a request. Null
 * when it cannot be read: most requests then go without the header, but the
 * push relay's settings, vault and Passwords calls are not sent at all.
 */
export function readLocalAccountMachineKey(secretsDir?: string): string | null {
  let dir: string;
  try {
    dir = path.resolve(secretsDir ?? resolveMachineAdeLayout().secretsDir);
  } catch {
    return null;
  }
  const at = Date.now();
  if (cachedMachineKey && cachedMachineKey.secretsDir === dir && at - cachedMachineKey.at < MACHINE_KEY_CACHE_MS) {
    return cachedMachineKey.value;
  }
  let value: string | null = null;
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(path.join(dir, "sync-cloud-relay.json"), "utf8"));
    const raw = parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>).machineKey : null;
    value = typeof raw === "string" && /^[A-Za-z0-9_-]{8,128}$/.test(raw.trim()) ? raw.trim() : null;
  } catch {
    value = null;
  }
  cachedMachineKey = { secretsDir: dir, value, at };
  return value;
}

/** The header to merge into an account-server or push-relay request; empty without a key. */
export function accountMachineKeyHeaders(machineKey?: string | null): Record<string, string> {
  const key = (machineKey === undefined ? readLocalAccountMachineKey() : machineKey)?.trim();
  return key ? { [ACCOUNT_MACHINE_KEY_HEADER]: key } : {};
}

/** Epoch ms or ISO from the wire, as ISO; null for anything else. */
export function readSignOutRevokedAt(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) return new Date(value).toISOString();
  return typeof value === "string" && Number.isFinite(Date.parse(value)) ? value : null;
}

/**
 * Whether a parsed error body says this computer was removed from the account
 * and must sign out. 403 only, and only the two definitive shapes.
 */
export function readMachineSignOutAnswer(
  status: number,
  body: unknown,
): { revokedAt: string | null } | null {
  if (status !== 403 || !body || typeof body !== "object" || Array.isArray(body)) return null;
  const record = body as Record<string, unknown>;
  if (record.code !== "machine_signed_out" && record.signOut !== true) return null;
  return { revokedAt: readSignOutRevokedAt(record.revokedAt) };
}

/** Same check on a fetch Response, reading a clone so the caller keeps the body. */
export async function readMachineSignOutResponse(response: Response): Promise<{ revokedAt: string | null } | null> {
  if (response.status !== 403) return null;
  try {
    return readMachineSignOutAnswer(403, await response.clone().json());
  } catch {
    return null;
  }
}

export type MachineSignedOutHandler = (input: { revokedAt: string | null; source: string }) => void;

let signedOutHandler: MachineSignedOutHandler | null = null;

/** Installed by the brain; null removes it. Other processes leave it unset. */
export function setMachineSignedOutHandler(handler: MachineSignedOutHandler | null): void {
  signedOutHandler = handler;
}

/** Report a definitive "this computer was removed from the account" answer. Never throws. */
export function reportMachineSignedOut(input: { revokedAt: string | null; source: string }): void {
  try {
    signedOutHandler?.(input);
  } catch {
    // The caller is already handling the refused request.
  }
}

type RemovedSignOutDeps = {
  account: {
    getStatus(): { signedIn: boolean; source?: string | null; sessionState?: string | null };
    signOut(options?: { reason?: "removed_from_account" | "removed_here"; removedAt?: string | null }): unknown;
    getSignedInAt?(): number | null;
  };
  /**
   * Someone signed in on this computer AFTER the removal: that sign-in is the
   * way back, so the computer re-pairs (`publishPairing`) instead of being
   * signed out again.
   */
  onSignedInSinceRemoval?: (input: { revokedAt: string | null }) => void;
  captureAnalytics?: (input: ProductAnalyticsCapture) => void;
  logger?: { warn(message: string, meta?: Record<string, unknown>): void };
};

/**
 * Sign this computer out because the account removed it. The same path as a
 * person's sign-out (the session is cleared and every DAEX process on this
 * computer sees it), with the reason and time kept so the desktop, the CLI
 * and the This computer card can say why. A computer that is already signed
 * out, or runs on an agent's env token, is left alone. An expired session
 * (for example, a computer whose Clerk grant was revoked while it was offline)
 * IS signed out here so its cached account data is cleared.
 */
export function signOutRemovedComputer(
  deps: RemovedSignOutDeps,
  input: { revokedAt: string | null; source: string },
): boolean {
  let status: { signedIn: boolean; source?: string | null; sessionState?: string | null };
  try {
    status = deps.account.getStatus();
  } catch {
    return false;
  }
  const hasSessionToClear = status.signedIn || status.sessionState === "expired";
  if (!hasSessionToClear || status.source === "env-token") return false;
  let signedInAt: number | null = null;
  try {
    signedInAt = deps.account.getSignedInAt?.() ?? null;
  } catch {
    signedInAt = null;
  }
  const revokedAtMs = input.revokedAt ? Date.parse(input.revokedAt) : Number.NaN;
  if (status.signedIn && signedInAt != null && Number.isFinite(revokedAtMs) && signedInAt > revokedAtMs) {
    deps.logger?.warn("account.removed_answered_by_sign_in", { source: input.source, revokedAt: input.revokedAt });
    try {
      deps.onSignedInSinceRemoval?.({ revokedAt: input.revokedAt });
    } catch {
      // The re-pair is best effort; the computer stays signed in either way.
    }
    return false;
  }
  try {
    deps.account.signOut({ reason: "removed_from_account", removedAt: input.revokedAt });
  } catch (error) {
    deps.logger?.warn("account.removed_sign_out_failed", { errorKind: error instanceof Error ? error.name : "unknown" });
    return false;
  }
  deps.logger?.warn("account.signed_out_removed_from_account", { source: input.source, revokedAt: input.revokedAt });
  try {
    deps.captureAnalytics?.({
      event: "ade_feature_used",
      surface: "api",
      properties: { feature: "account", action: "signed_out_removed", outcome: "completed" },
      projectId: null,
      dedupeKey: "signed_out_removed:completed",
      minimumIntervalMs: 60 * 60 * 1_000,
    });
  } catch {
    // Telemetry never changes the sign-out.
  }
  return true;
}

/**
 * Epoch ms at which the account hid this computer ("Forget"), as the brain's
 * heartbeat last heard it, or null while it is listed. Process-wide so the
 * Activity publisher (a different service in the same brain) can read it: a
 * forgotten computer stays signed in, but publishes no Activity until it is
 * listed again.
 */
let localMachineForgottenAt: number | null = null;

export function setLocalMachineForgottenAt(value: number | null): void {
  localMachineForgottenAt = value;
}

export function isLocalMachineForgotten(): boolean {
  return localMachineForgottenAt != null;
}
