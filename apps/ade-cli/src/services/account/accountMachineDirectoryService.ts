import os from "node:os";
import { RemoteTargetRegistry } from "../../../../desktop/src/main/services/remoteRuntime/remoteTargetRegistry";
import {
  DesktopPairedMachineStore,
  type PairWithAccountMachineOptions,
} from "../../../../desktop/src/main/services/remoteRuntime/syncPairedMachineStore";
import type { RemoteRuntimeTarget } from "../../../../desktop/src/shared/types/remoteRuntime";
import type { DesktopPairedMachineCredentials } from "../../../../desktop/src/shared/types/pairedRuntime";
import type {
  AdeAccountMachine,
  AdeAccountMachineForgetResult,
  AdeAccountMachinePairResult,
  AdeAccountMachineRemovalResult,
  AdeAccountMachinesResult,
  AdeAccountMachineUnforgetResult,
} from "../../../../desktop/src/shared/types/account";
import {
  ACCOUNT_MACHINE_CLOUD_COMPUTER_CODE,
  ACCOUNT_MACHINE_CLOUD_COMPUTER_ERROR,
  ACCOUNT_MACHINE_KEY_HEADER,
  accountMachineDisplayName,
  accountMachineSecureSyncEndpoints,
  createAccountDirectoryCorrelationId,
  fetchAccountMachines,
  parseAccountMachine,
  parseAccountMachineWipe,
  readBoundedAccountDirectoryJson,
  resolveTrustedAccountDirectoryBaseUrl,
  selectAccountMachine,
  shouldIgnoreDevelopmentAccountDirectoryUrl,
  warnDevelopmentClerkIgnored,
} from "../../../../desktop/src/shared/accountDirectory";
import type {
  AccountAuthService,
  AccountSessionReadState,
  AccountSessionState,
} from "./accountAuthService";
import { defaultRelayUrl } from "../sync/syncCloudRelayStore";
import {
  readLocalAccountMachineKey,
  readMachineSignOutResponse,
  reportMachineSignedOut,
} from "./accountMachineSignOut";
import { BRAND } from "../../../../desktop/src/shared/brand";

type AccountMachinePairer = {
  pairWithAccountMachine(
    machine: AdeAccountMachine,
    accountToken: string,
    deviceName: string,
    options?: PairWithAccountMachineOptions,
  ): Promise<Pick<
    DesktopPairedMachineCredentials,
    "hostIdentity" | "endpoints"
  > & Partial<Pick<DesktopPairedMachineCredentials, "accountOwnerUserId">>>;
  get?(hostDeviceIdOrMachineKey: string): DesktopPairedMachineCredentials | null;
  save?(credentials: DesktopPairedMachineCredentials): DesktopPairedMachineCredentials;
  remove?(hostDeviceIdOrMachineKey: string): boolean;
};

type AccountMachineCredentialPruner = Pick<
  DesktopPairedMachineStore,
  "pruneAccountOwned" | "removeAll"
>;

type AccountMachineTargetPruner = Pick<
  RemoteTargetRegistry,
  "pruneAccountOwned" | "removeAll" | "list" | "remove"
>;

export type AccountMachineTrustReconciliationResult = {
  removedTargetIds: string[];
  removedCredentialHostIds: string[];
};

/**
 * Remove client-side machine trust that belongs to a different signed-in ADE
 * account; ownerless PIN/address/SSH credentials survive that. A real
 * sign-out (`signedOut`) forgets every saved machine, ownerless ones included,
 * so a signed-out computer keeps no way into the person's machines. A null
 * owner without it (an expired or unreadable session) removes nothing.
 * Any target left pointing at a removed credential is unusable and is removed
 * in the same pass so a partial historical write cannot leak its machine name.
 */
export function reconcileAccountOwnedMachineTrust(
  currentOwnerUserIdValue: string | null,
  options: {
    pairedStore?: AccountMachineCredentialPruner;
    targetRegistry?: AccountMachineTargetPruner;
    /** The person signed out: no session is left (not an expired or unreadable one). */
    signedOut?: boolean;
  } = {},
): AccountMachineTrustReconciliationResult {
  const currentOwnerUserId = currentOwnerUserIdValue?.trim() || null;
  const forgetAll = !currentOwnerUserId && options.signedOut === true;
  const pairedStore = options.pairedStore ?? new DesktopPairedMachineStore();
  const targetRegistry = options.targetRegistry ?? new RemoteTargetRegistry();
  const removedCredentials = forgetAll
    ? pairedStore.removeAll()
    : currentOwnerUserId ? pairedStore.pruneAccountOwned(currentOwnerUserId) : [];
  const removedCredentialIds = new Set<string>();
  for (const credentials of removedCredentials) {
    removedCredentialIds.add(credentials.hostIdentity.deviceId);
    if (credentials.machineKey) removedCredentialIds.add(credentials.machineKey);
  }

  const removedTargetIds = new Set(
    (forgetAll
      ? targetRegistry.removeAll()
      : currentOwnerUserId ? targetRegistry.pruneAccountOwned(currentOwnerUserId) : []
    ).map((target) => target.id),
  );
  for (const target of targetRegistry.list()) {
    const reference = target.pairedMachine;
    if (
      !reference
      || (!removedCredentialIds.has(reference.hostIdentity)
        && !(reference.machineKey && removedCredentialIds.has(reference.machineKey)))
    ) continue;
    if (targetRegistry.remove(target.id)) removedTargetIds.add(target.id);
  }

  return {
    removedTargetIds: [...removedTargetIds],
    removedCredentialHostIds: removedCredentials.map(
      (credentials) => credentials.hostIdentity.deviceId,
    ),
  };
}

/**
 * Drop local saved targets and desktop pairings matching a set of removed or
 * forgotten account machines. Never touches hand-added SSH/PIN targets whose
 * machineKey and hostIdentity do not match any entry in `dropped`.
 */
export function pruneLocalTargetsForDroppedMachines(
  dropped: ReadonlyArray<{ machineKey?: string | null; deviceId?: string | null }>,
  options: {
    pairedStore?: Pick<DesktopPairedMachineStore, "remove">;
    targetRegistry?: Pick<RemoteTargetRegistry, "list" | "remove">;
  } = {},
): string[] {
  if (dropped.length === 0) return [];
  const lowerKeys = new Set<string>();
  const rawKeys = new Set<string>();
  const deviceIds = new Set<string>();
  for (const entry of dropped) {
    const rawKey = entry.machineKey?.trim();
    if (rawKey) {
      rawKeys.add(rawKey);
      lowerKeys.add(rawKey.toLowerCase());
    }
    const deviceId = entry.deviceId?.trim();
    if (deviceId) deviceIds.add(deviceId);
  }
  if (lowerKeys.size === 0 && deviceIds.size === 0) return [];
  const pairedStore = options.pairedStore ?? new DesktopPairedMachineStore();
  const targetRegistry = options.targetRegistry ?? new RemoteTargetRegistry();
  const removedTargetIds: string[] = [];
  for (const target of targetRegistry.list()) {
    const paired = target.pairedMachine;
    if (!paired) continue;
    const keyMatch = Boolean(paired.machineKey && lowerKeys.has(paired.machineKey.trim().toLowerCase()));
    const deviceMatch = Boolean(paired.hostIdentity && deviceIds.has(paired.hostIdentity.trim()));
    if (!keyMatch && !deviceMatch) continue;
    if (targetRegistry.remove(target.id)) removedTargetIds.push(target.id);
    if (paired.hostIdentity) pairedStore.remove(paired.hostIdentity);
    if (paired.machineKey) pairedStore.remove(paired.machineKey);
  }
  for (const key of rawKeys) pairedStore.remove(key);
  for (const deviceId of deviceIds) pairedStore.remove(deviceId);
  return removedTargetIds;
}

/**
 * Remove a hand-added local server (SSH or local PIN pairing with no account
 * row) by target id, hostname, or display name. Returns the removed target id
 * when matched, or null when no local-only target matched.
 */
export function findHandAddedLocalTargets(
  selectorValue: string,
  options: {
    targetRegistry?: Pick<RemoteTargetRegistry, "list">;
  } = {},
): RemoteRuntimeTarget[] {
  const selector = selectorValue.trim();
  if (!selector) return [];
  const lower = selector.toLowerCase();
  const targetRegistry = options.targetRegistry ?? new RemoteTargetRegistry();
  const localOnly = targetRegistry.list().filter(
    (target) => !target.accountOwnerUserId && !target.pairedMachine?.machineKey?.trim(),
  );
  const byId = localOnly.find((target) => target.id === selector);
  if (byId) return [byId];
  return localOnly.filter((target) =>
    target.hostname.trim().toLowerCase() === lower
    || target.name.trim().toLowerCase() === lower
    || target.pairedMachine?.hostIdentity?.trim() === selector);
}

export function removeHandAddedLocalTarget(
  selectorValue: string,
  options: {
    pairedStore?: Pick<DesktopPairedMachineStore, "remove">;
    targetRegistry?: Pick<RemoteTargetRegistry, "list" | "remove">;
  } = {},
): RemoteRuntimeTarget | null {
  const targetRegistry = options.targetRegistry ?? new RemoteTargetRegistry();
  const pairedStore = options.pairedStore ?? new DesktopPairedMachineStore();
  const matches = findHandAddedLocalTargets(selectorValue, { targetRegistry });
  if (matches.length !== 1) return null;
  const target = matches[0]!;
  targetRegistry.remove(target.id);
  if (target.pairedMachine?.hostIdentity) pairedStore.remove(target.pairedMachine.hostIdentity);
  if (target.pairedMachine?.machineKey) pairedStore.remove(target.pairedMachine.machineKey);
  return target;
}

export type AccountMachinePairOptions = Pick<
  PairWithAccountMachineOptions,
  "connectTimeoutMs" | "pairingTimeoutMs" | "signal" | "onStage" | "logger"
>;

export type AccountMachineListOptions = {
  signal?: AbortSignal;
  timeoutMs?: number;
};

export type AccountMachineDeleteOptions = AccountMachineListOptions & {
  /**
   * Also ask the computer to wipe its DAEX data ("Sign out and wipe"). The
   * server revokes it in the same step; the wipe runs on its next register.
   */
  wipe?: boolean;
  /** This computer's machine key, so the server refuses a wipe of the caller itself. */
  fromMachineKey?: string | null;
};
export type AccountMachineRenameOptions = AccountMachineListOptions;

/**
 * The machine left the account roster, but the push relay could not clear the
 * Activity it published. Callers must not report a clean removal: the user is
 * about to open Activity and see that machine's agents still there.
 */
export class AccountMachineActivityPurgeError extends Error {
  readonly code = "activity_purge_failed" as const;
  /** The directory row is gone and the machine can no longer re-register. */
  readonly machineRemoved = true;

  constructor(readonly machineKey: string, readonly detail: string | null) {
    super(
      `This machine was removed from your ${BRAND.NAME} account, but its Activity couldn't be cleared. Its agents may keep showing in Activity — try removing it again.`,
    );
    this.name = "AccountMachineActivityPurgeError";
  }
}

/**
 * A machine action the account server answered with a named refusal. The
 * message is the sentence to show; `code` is what a caller branches on.
 * `machine_signed_out`: THIS computer was removed from the account (it signs
 * itself out). `cloud_computer`: a live DAEX Cloud computer, which only
 * "Delete computer" removes. `not_found`: the row is already gone.
 */
export class AccountMachineDirectoryAnswerError extends Error {
  constructor(
    readonly code: "machine_signed_out" | "cloud_computer" | "not_found",
    message: string,
  ) {
    super(message);
    this.name = "AccountMachineDirectoryAnswerError";
  }
}

/**
 * Read a directory failure body without letting a malformed or oversized
 * response mask the removal outcome; anything unreadable falls back to the
 * generic status error.
 */
/** The server refused a wipe; the message is the server's own sentence. */
export class AccountMachineWipeRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AccountMachineWipeRefusedError";
  }
}

async function readActivityPurgeFailure(
  response: Response,
): Promise<{ detail: string | null } | null> {
  try {
    const body = await readBoundedAccountDirectoryJson(response);
    if (!body || typeof body !== "object") return null;
    const record = body as Record<string, unknown>;
    if (record.code !== "activity_purge_failed") return null;
    return {
      detail: typeof record.detail === "string" && record.detail.trim()
        ? record.detail.trim()
        : null,
    };
  } catch {
    return null;
  }
}

function packagedSafeAccountDirectoryOverride(
  rawUrl: string | null | undefined,
): string | undefined {
  if (shouldIgnoreDevelopmentAccountDirectoryUrl(rawUrl, process.env)) {
    warnDevelopmentClerkIgnored();
    return undefined;
  }
  return rawUrl ?? undefined;
}

/**
 * "Signed out", "the saved sign-in expired", and "this machine's stored session
 * could not be READ" look identical to `getStatus()` — all three report
 * `signedIn: false` — but they need different words. Signing out is something
 * the user did; an expired session is one the identity provider rejected; an
 * unreadable session is a local decrypt/credential-store failure that has
 * changed nothing about the account, and telling the user to sign in makes
 * them destroy a session that is still perfectly valid. Only the first two
 * tell them to sign in.
 */
function notSignedInMessage(
  readState: AccountSessionReadState | undefined,
  action: "remove a machine from your DAEX account" | "rename a machine" | "forget a machine",
  sessionState?: AccountSessionState,
): string {
  if (readState === "unreadable" || sessionState === "unreadable") {
    return `${BRAND.NAME} couldn't read this computer's saved sign-in, so nothing was changed. Wait a moment and try again to ${action}; if it keeps failing, sign in again on this computer.`;
  }
  if (sessionState === "expired") {
    return `Your ${BRAND.NAME} account sign-in expired — sign in again to ${action}.`;
  }
  return `Not signed in — sign in to ${action}.`;
}

export class AccountMachineDirectoryService {
  constructor(
    private readonly account: Pick<AccountAuthService, "getStatus" | "getAccessToken">
      & Partial<Pick<AccountAuthService, "getSessionReadState" | "getSessionState">>,
    private readonly options: {
      directoryBaseUrl?: () => string | null;
      pairedStore?: AccountMachinePairer;
      targetRegistry?: Pick<RemoteTargetRegistry, "save">;
      deviceName?: () => string;
      appVersion?: string;
      fetchImpl?: typeof fetch;
      relayBaseUrls?: readonly string[];
      /**
       * This computer's account machine key, sent as `X-ADE-Machine-Key`.
       * Defaults to the key in this computer's shared identity file.
       */
      localMachineKey?: () => string | null;
      /**
       * Skip direct on-disk target pruning inside list/delete/forget when the
       * caller owns connection teardown + target removal (e.g. desktop
       * `accountBridge.onMachinesDropped` → `runtimeBridge.removeTargetsForMachine`).
       */
      skipLocalTargetPrune?: boolean;
      /**
       * Called whenever `listMachines()` sees removed or forgotten machines
       * that are no longer active, so connection pools (e.g. agent/CTO bridges)
       * can immediately close live sockets for them.
       */
      onMachinesDropped?: (dropped: ReadonlyArray<{ machineKey: string; deviceId?: string | null }>) => void;
    } = {},
  ) {}

  async listMachines(options: AccountMachineListOptions = {}): Promise<AdeAccountMachinesResult> {
    const status = this.account.getStatus();
    if (!status.signedIn && status.source !== "env-token") {
      // An unreadable stored session is a local failure, not a sign-out. Report
      // it as unavailable so the surface says "couldn't load" instead of
      // inviting the user to sign in over a session that is still valid.
      const sessionState = status.sessionState ?? this.account.getSessionState?.();
      if (this.account.getSessionReadState?.() === "unreadable" || sessionState === "unreadable") {
        return {
          state: "unavailable",
          machines: [],
          message: `${BRAND.NAME} couldn't read this computer's saved sign-in. Try again in a moment.`,
        };
      }
      // A provider-rejected session is a real sign-out, but the user should be
      // told it expired rather than that they were never signed in.
      if (sessionState === "expired") {
        return {
          state: "auth_expired",
          machines: [],
          message: `Your ${BRAND.NAME} account session expired. Run \`daex login\` again.`,
        };
      }
      return { state: "signed_out", machines: [], message: null };
    }
    let token: string;
    try {
      token = await this.account.getAccessToken();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return /not signed in|session expired/i.test(message)
        ? { state: "auth_expired", machines: [], message: `Your ${BRAND.NAME} account session expired. Run \`daex login\` again.` }
        : { state: "unavailable", machines: [], message };
    }
    const listed = await fetchAccountMachines({
      baseUrl: resolveTrustedAccountDirectoryBaseUrl(
        packagedSafeAccountDirectoryOverride(
          this.options.directoryBaseUrl?.() ?? process.env.ADE_ACCOUNT_DIRECTORY_URL,
        ),
      ),
      accessToken: token,
      refreshAccessToken: () => this.account.getAccessToken({ forceRefresh: true }),
      fetchImpl: this.options.fetchImpl,
      signal: options.signal,
      timeoutMs: options.timeoutMs,
      machineKey: this.readLocalMachineKey(),
      onMachineSignedOut: ({ revokedAt }) => {
        reportMachineSignedOut({ revokedAt, source: "account_directory" });
      },
    });
    if (listed.state === "ok") {
      const activeKeys = new Set(listed.machines.map((machine) => machine.machineKey.trim().toLowerCase()));
      const activeDeviceIds = new Set(listed.machines.flatMap((machine) => (machine.deviceId?.trim() ? [machine.deviceId.trim()] : [])));
      const dropped = [...(listed.removed ?? []), ...(listed.forgotten ?? [])].filter((entry) => {
        const key = entry.machineKey.trim().toLowerCase();
        const deviceId = entry.deviceId?.trim() || null;
        return !activeKeys.has(key) && !(deviceId && activeDeviceIds.has(deviceId));
      });
      if (!this.options.skipLocalTargetPrune && dropped.length > 0) {
        try {
          const pairedRemove = this.options.pairedStore?.remove
            ? { remove: this.options.pairedStore.remove.bind(this.options.pairedStore) }
            : undefined;
          const registry = this.options.targetRegistry as Partial<Pick<RemoteTargetRegistry, "list" | "remove">> | undefined;
          const hasFullRegistry = Boolean(
            registry && typeof registry.list === "function" && typeof registry.remove === "function",
          );
          if (!this.options.pairedStore && !this.options.targetRegistry) {
            // Default stores (e.g. CLI RPC directory): prune both default target registry and desktop paired store.
            pruneLocalTargetsForDroppedMachines(dropped);
          } else if (hasFullRegistry && registry) {
            pruneLocalTargetsForDroppedMachines(dropped, {
              ...(pairedRemove ? { pairedStore: pairedRemove } : {}),
              targetRegistry: { list: registry.list!.bind(registry), remove: registry.remove!.bind(registry) },
            });
          } else if (pairedRemove) {
            // Bridge directory instances (agent / CTO pools) supply a pairing
            // store without a saved-target registry; prune their pairings directly.
            for (const entry of dropped) {
              const key = entry.machineKey.trim();
              if (key) pairedRemove.remove(key);
              const deviceId = entry.deviceId?.trim();
              if (deviceId) pairedRemove.remove(deviceId);
            }
          }
        } catch {
          // Best-effort local cache cleanup; never fail a directory list.
        }
      }
      if (dropped.length > 0 && this.options.onMachinesDropped) {
        try {
          this.options.onMachinesDropped(dropped);
        } catch {
          // Best-effort connection teardown; never fail a directory list.
        }
      }
    }
    return listed;
  }

  /**
   * One account-directory call about a machine row, with the account bearer
   * and this computer's machine key. Retries once with a refreshed token on
   * 401. Maps the answers every machine action shares: 401 (the sign-in
   * expired), 403 `machine_signed_out` (THIS computer was removed from the
   * account; reported so the brain signs it out), 409 `cloud_computer`, and an
   * unreachable or slow directory.
   */
  private async sendMachineRequest(
    machineKey: string,
    request: {
      method: "DELETE" | "POST" | "PATCH";
      suffix?: string;
      body?: unknown;
      action: "remove a machine from your DAEX account" | "rename a machine" | "forget a machine";
      cancelledMessage: string;
      /** A 409 that carries the server's own sentence is a refused wipe, said as such. */
      wipeRefusalsAreAnswers?: boolean;
    },
    options: AccountMachineListOptions = {},
  ): Promise<Response> {
    const status = this.account.getStatus();
    if (!status.signedIn && status.source !== "env-token") {
      throw new Error(notSignedInMessage(
        this.account.getSessionReadState?.(),
        request.action,
        status.sessionState ?? this.account.getSessionState?.(),
      ));
    }
    let token: string;
    try {
      token = (await this.account.getAccessToken()).trim();
    } catch {
      throw new Error(`Your ${BRAND.NAME} account session expired. Sign in again.`);
    }
    if (!token) throw new Error(`Your ${BRAND.NAME} account session expired. Sign in again.`);

    const baseUrl = resolveTrustedAccountDirectoryBaseUrl(
      packagedSafeAccountDirectoryOverride(
        this.options.directoryBaseUrl?.() ?? process.env.ADE_ACCOUNT_DIRECTORY_URL,
      ),
    );
    if (!baseUrl) {
      throw new Error(
        "Machine directory isn't configured — set a trusted https directory URL on this machine.",
      );
    }

    const controller = new AbortController();
    const onAbort = () => controller.abort(options.signal?.reason);
    if (options.signal?.aborted) onAbort();
    else options.signal?.addEventListener("abort", onAbort, { once: true });
    const timeoutMs = Math.max(250, Math.floor(options.timeoutMs ?? 8_000));
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    timer.unref?.();
    const correlationId = createAccountDirectoryCorrelationId();
    const localMachineKey = this.readLocalMachineKey();
    try {
      const send = (accessToken: string): Promise<Response> =>
        (this.options.fetchImpl ?? fetch)(
          `${baseUrl}/account/machines/${encodeURIComponent(machineKey)}${request.suffix ?? ""}`,
          {
            method: request.method,
            headers: {
              accept: "application/json",
              authorization: `Bearer ${accessToken}`,
              ...(request.body === undefined ? {} : { "content-type": "application/json" }),
              "x-ade-correlation-id": correlationId,
              ...(localMachineKey ? { [ACCOUNT_MACHINE_KEY_HEADER]: localMachineKey } : {}),
            },
            ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }),
            credentials: "omit",
            referrerPolicy: "no-referrer",
            cache: "no-store",
            redirect: "error",
            signal: controller.signal,
          },
        );
      let response = await send(token);
      if (response.status === 401) {
        await response.body?.cancel().catch(() => {});
        let refreshedToken: string | null = null;
        try {
          refreshedToken = (await this.account.getAccessToken({ forceRefresh: true })).trim() || null;
        } catch {
          // Preserve the original auth-expired classification below.
        }
        if (refreshedToken) response = await send(refreshedToken);
      }
      if (response.status === 403) {
        const signedOut = await readMachineSignOutResponse(response);
        if (signedOut) {
          reportMachineSignedOut({ revokedAt: signedOut.revokedAt, source: "account_directory" });
          throw new AccountMachineDirectoryAnswerError(
            "machine_signed_out",
            `This computer was removed from your ${BRAND.NAME} account and signed out. Sign in to use it again.`,
          );
        }
      }
      if (response.status === 409) {
        const body = await readBoundedAccountDirectoryJson(response).catch(() => null);
        if (
          body
          && typeof body === "object"
          && (body as Record<string, unknown>).code === ACCOUNT_MACHINE_CLOUD_COMPUTER_CODE
        ) {
          throw new AccountMachineDirectoryAnswerError("cloud_computer", ACCOUNT_MACHINE_CLOUD_COMPUTER_ERROR);
        }
        const said = body && typeof body === "object" && typeof (body as Record<string, unknown>).error === "string"
          ? ((body as Record<string, unknown>).error as string).trim()
          : "";
        // A wipe the server refused names why (this computer, a DAEX Cloud computer).
        if (request.wipeRefusalsAreAnswers && said) throw new AccountMachineWipeRefusedError(said);
        throw new Error("Machine directory returned 409.");
      }
      if (response.status === 401 || response.status === 403) {
        throw new Error(`Your ${BRAND.NAME} account session expired. Sign in again.`);
      }
      return response;
    } catch (error) {
      if (error instanceof AccountMachineDirectoryAnswerError || error instanceof AccountMachineWipeRefusedError) {
        throw error;
      }
      if (error instanceof Error && /account session expired|directory returned/i.test(error.message)) {
        throw error;
      }
      if (options.signal?.aborted) {
        throw new Error(request.cancelledMessage);
      }
      throw new Error(timedOut ? "Machine directory timed out." : "Couldn't reach the machine directory.");
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
    }
  }

  private readLocalMachineKey(): string | null {
    try {
      const key = this.options.localMachineKey
        ? this.options.localMachineKey()
        : readLocalAccountMachineKey();
      return key?.trim() || null;
    } catch {
      return null;
    }
  }

  /**
   * "Remove from account": the machine leaves the list on every device and is
   * signed out (the server ends the sign-in grants it kept for it, and the
   * computer signs itself out on its next call).
   */
  async deleteMachine(
    machineKeyValue: string,
    options: AccountMachineDeleteOptions = {},
  ): Promise<AdeAccountMachineRemovalResult> {
    const machineKey = machineKeyValue.trim();
    if (!machineKey) throw new Error("Machine key is required.");
    const wipeQuery = options.wipe
      ? `?${new URLSearchParams({ wipe: "1", ...(options.fromMachineKey?.trim() ? { from: options.fromMachineKey.trim() } : {}) })}`
      : "";
    const response = await this.sendMachineRequest(machineKey, {
      method: "DELETE",
      ...(wipeQuery ? { suffix: wipeQuery, wipeRefusalsAreAnswers: true } : {}),
      action: "remove a machine from your DAEX account",
      cancelledMessage: "Machine removal was cancelled.",
    }, options);
    if (options.wipe && response.status === 404) {
      await response.body?.cancel().catch(() => {});
      throw new AccountMachineWipeRefusedError(`That computer is no longer on your ${BRAND.NAME} account.`);
    }
    if (!response.ok) {
      // A partial removal (roster row gone, Activity left behind) has to read
      // as a failure, or the UI reports success over a feed that still shows
      // the machine's agents.
      const purgeFailure = await readActivityPurgeFailure(response);
      if (purgeFailure) {
        throw new AccountMachineActivityPurgeError(machineKey, purgeFailure.detail);
      }
      throw new Error(`Machine directory returned ${response.status}.`);
    }
    const body = response.status === 204
      ? null
      : await readBoundedAccountDirectoryJson(response).catch(() => null);
    const record = body && typeof body === "object" ? body as Record<string, unknown> : {};
    if (!this.options.skipLocalTargetPrune) {
      try {
        pruneLocalTargetsForDroppedMachines([{ machineKey }]);
      } catch {
        // Best-effort local cleanup after authoritative server removal.
      }
    }
    return {
      ok: true,
      machineKey,
      ...(typeof record.grantsRevoked === "number" && Number.isFinite(record.grantsRevoked)
        ? { grantsRevoked: record.grantsRevoked }
        : {}),
      ...(typeof record.grantsUnknown === "boolean" ? { grantsUnknown: record.grantsUnknown } : {}),
      ...(options.wipe ? { wipe: parseAccountMachineWipe(record.wipe) } : {}),
    };
  }

  /**
   * "Forget": hide a machine from the account's list on every device. It
   * stays signed in; "Show again" or a reconnect from that computer lists it
   * again. No revocation.
   */
  async forgetMachine(
    machineKeyValue: string,
    options: AccountMachineListOptions = {},
  ): Promise<AdeAccountMachineForgetResult> {
    const machineKey = machineKeyValue.trim();
    if (!machineKey) throw new Error("Machine key is required.");
    const response = await this.sendMachineRequest(machineKey, {
      method: "POST",
      suffix: "/forget",
      action: "forget a machine",
      cancelledMessage: "Forgetting the machine was cancelled.",
    }, options);
    if (response.status === 404) {
      await response.body?.cancel().catch(() => {});
      throw new AccountMachineDirectoryAnswerError(
        "not_found",
        `That computer is no longer in your ${BRAND.NAME} account.`,
      );
    }
    // 502 with machineForgotten: the machine is hidden and only clearing its
    // Activity failed; Forget is done, and a later Forget retries the cleanup.
    const body = response.ok || response.status === 502
      ? await readBoundedAccountDirectoryJson(response).catch(() => null)
      : null;
    const record = body && typeof body === "object" ? body as Record<string, unknown> : {};
    if (!response.ok && !(response.status === 502 && record.machineForgotten === true)) {
      await response.body?.cancel().catch(() => {});
      throw new Error(`Machine directory returned ${response.status}.`);
    }
    const forgottenAt = typeof record.forgottenAt === "number" && Number.isFinite(record.forgottenAt)
      ? record.forgottenAt
      : Date.now();
    if (!this.options.skipLocalTargetPrune) {
      try {
        pruneLocalTargetsForDroppedMachines([{ machineKey }]);
      } catch {
        // Best-effort local cleanup after authoritative server forget.
      }
    }
    return { ok: true, machineKey, forgottenAt };
  }

  /** "Show again": list a forgotten machine again. Idempotent. */
  async unforgetMachine(
    machineKeyValue: string,
    options: AccountMachineListOptions = {},
  ): Promise<AdeAccountMachineUnforgetResult> {
    const machineKey = machineKeyValue.trim();
    if (!machineKey) throw new Error("Machine key is required.");
    const response = await this.sendMachineRequest(machineKey, {
      method: "DELETE",
      suffix: "/forget",
      action: "forget a machine",
      cancelledMessage: "Showing the machine again was cancelled.",
    }, options);
    await response.body?.cancel().catch(() => {});
    if (!response.ok) throw new Error(`Machine directory returned ${response.status}.`);
    return { ok: true, machineKey };
  }

  async renameMachine(
    machineKeyValue: string,
    customNameValue: string | null,
    options: AccountMachineRenameOptions = {},
  ): Promise<AdeAccountMachine> {
    const machineKey = machineKeyValue.trim();
    if (!machineKey) throw new Error("Machine key is required.");
    const customName = customNameValue?.trim() || null;
    if (customName && customName.length > 80) {
      throw new Error("Machine name must be 80 characters or fewer.");
    }
    const response = await this.sendMachineRequest(machineKey, {
      method: "PATCH",
      body: { customName },
      action: "rename a machine",
      cancelledMessage: "Machine rename was cancelled.",
    }, options);
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new Error(`Machine directory returned ${response.status}.`);
    }
    let machine: AdeAccountMachine | null = null;
    try {
      machine = parseAccountMachine(await readBoundedAccountDirectoryJson(response));
    } catch {
      machine = null;
    }
    if (!machine) throw new Error("Machine directory returned unreadable data.");
    return machine;
  }

  async pairMachine(
    query: string,
    options: AccountMachinePairOptions = {},
  ): Promise<AdeAccountMachinePairResult> {
    const directoryStartedAt = Date.now();
    const listed = await this.listMachines(options);
    options.logger?.info("account.pair.directory", {
      state: listed.state,
      durationMs: Date.now() - directoryStartedAt,
    });
    if (listed.state === "signed_out" || listed.state === "auth_expired") {
      throw new Error("Not signed in — run `daex login`. Direct local and SSH routes stay reachable meanwhile.");
    }
    if (listed.state !== "ok") {
      throw new Error(listed.message ?? "The account machine directory is unavailable.");
    }
    const machine = selectAccountMachine(listed.machines, query);
    return await this.pairListedMachine(machine, options);
  }

  async pairListedMachine(
    machine: AdeAccountMachine,
    options: AccountMachinePairOptions = {},
  ): Promise<AdeAccountMachinePairResult> {
    const relayBaseUrls = this.options.relayBaseUrls ?? [defaultRelayUrl()];
    const hasVerifiedRelayRoute = accountMachineSecureSyncEndpoints(
      machine,
      relayBaseUrls,
    ).length > 0;
    if (!machine.online && !hasVerifiedRelayRoute) {
      throw new Error(`${machine.name ?? machine.machineKey} is offline and cannot be connected.`);
    }
    const hostDeviceId = machine.deviceId?.trim();
    if (!hostDeviceId) throw new Error(`${machine.name ?? machine.machineKey} is missing a stable device id.`);

    const initialStatus = this.account.getStatus();
    const accountOwnerUserId = initialStatus.signedIn
      ? initialStatus.userId?.trim() ?? ""
      : "";
    if (!accountOwnerUserId) {
      throw new Error(`Your ${BRAND.NAME} account identity is unavailable. Sign in again.`);
    }
    const token = (await this.account.getAccessToken()).trim();
    const refreshedStatus = this.account.getStatus();
    if (
      !token
      || !refreshedStatus.signedIn
      || refreshedStatus.userId?.trim() !== accountOwnerUserId
    ) {
      throw new Error(`Your ${BRAND.NAME} account changed before the connection started. Try again.`);
    }
    const authorizeAccountCommit = async (expectedOwnerUserId: string): Promise<boolean> => {
      const before = this.account.getStatus();
      if (!before.signedIn || before.userId?.trim() !== expectedOwnerUserId) return false;
      try {
        const currentToken = (await this.account.getAccessToken()).trim();
        const after = this.account.getStatus();
        return Boolean(
          currentToken
          && currentToken === token
          && after.signedIn
          && after.userId?.trim() === expectedOwnerUserId,
        );
      } catch {
        return false;
      }
    };
    const pairedStore = this.options.pairedStore ?? new DesktopPairedMachineStore();
    const priorCredentials = pairedStore.get?.(hostDeviceId)
      ?? pairedStore.get?.(machine.machineKey)
      ?? null;
    const credentials = await pairedStore.pairWithAccountMachine(
      machine,
      token,
      this.options.deviceName?.() ?? `${BRAND.NAME} CLI on ${os.hostname()}`,
      {
        ...options,
        appVersion: this.options.appVersion,
        relayBaseUrls,
        accountOwnerUserId,
        authorizeAccountCommit,
      },
    );
    if (!await authorizeAccountCommit(accountOwnerUserId)) {
      this.reconcileStaleAccountCommit({
        pairedStore,
        credentials,
        priorCredentials,
        expectedOwnerUserId: accountOwnerUserId,
      });
      throw new Error(`Your ${BRAND.NAME} account changed before this machine could be saved. Try again.`);
    }
    const firstEndpoint = credentials.endpoints[0];
    const displayName = accountMachineDisplayName(machine);
    const fallbackHostname = (() => {
      if (!firstEndpoint) return machine.name ?? machine.machineKey;
      try {
        return new URL(firstEndpoint).hostname;
      } catch {
        return machine.name ?? machine.machineKey;
      }
    })();
    const target: RemoteRuntimeTarget = (this.options.targetRegistry ?? new RemoteTargetRegistry()).save({
      name: displayName ?? credentials.hostIdentity.name,
      hostname: fallbackHostname,
      transport: "paired",
      pairedMachine: {
        hostIdentity: credentials.hostIdentity.deviceId,
        machineKey: machine.machineKey,
      },
      accountOwnerUserId,
      sshUser: null,
      port: null,
      sshKeyPath: null,
      // Account-created targets always use the paired runtime bridge. Do not
      // synthesize an SSH fallback from account-directory endpoint data.
      routes: [],
    });
    return {
      targetId: target.id,
      machineKey: machine.machineKey,
      deviceId: hostDeviceId,
      name: displayName ?? credentials.hostIdentity.name,
    };
  }

  private reconcileStaleAccountCommit(args: {
    pairedStore: AccountMachinePairer;
    credentials: Pick<DesktopPairedMachineCredentials, "hostIdentity" | "endpoints">
      & Partial<Pick<DesktopPairedMachineCredentials, "accountOwnerUserId">>;
    priorCredentials: DesktopPairedMachineCredentials | null;
    expectedOwnerUserId: string;
  }): void {
    if (args.credentials.accountOwnerUserId !== args.expectedOwnerUserId) return;
    const current = args.pairedStore.get?.(args.credentials.hostIdentity.deviceId);
    if (!current || current.accountOwnerUserId !== args.expectedOwnerUserId) return;

    const currentStatus = this.account.getStatus();
    const activeOwnerUserId = currentStatus.signedIn
      ? currentStatus.userId?.trim() ?? null
      : null;
    const prior = args.priorCredentials;
    // Only a prior record that holds the secret this pairing just saved goes
    // back. A host that predates account staging replaced the secret when it
    // answered, so the prior one would be "pair it again" on every connect.
    // Removing it instead lets the next account connect pair cleanly.
    if (
      prior
      && prior.secret === current.secret
      && (prior.accountOwnerUserId == null || prior.accountOwnerUserId === activeOwnerUserId)
      && args.pairedStore.save
    ) {
      args.pairedStore.save(prior);
      return;
    }
    args.pairedStore.remove?.(args.credentials.hostIdentity.deviceId);
  }
}
