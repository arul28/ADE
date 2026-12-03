import fs from "node:fs";
import path from "node:path";
import { createHmac, randomBytes } from "node:crypto";
import { safeJsonParse } from "../../../../desktop/src/main/services/shared/utils";
import { writeFileAtomic } from "../../../../desktop/src/main/services/state/durableFile";
import { DEFAULT_ADE_TUNNEL_RELAY_URL } from "../../../../desktop/src/shared/accountDirectory";
import { FileStampedMemo, readTextIfExists } from "../../lib/fileStampedMemo";
import { BRAND } from "../../../../desktop/src/shared/brand";

const DEFAULT_RELAY_URL = DEFAULT_ADE_TUNNEL_RELAY_URL;

/** The identity file's name inside the machine secrets directory. */
export const SYNC_CLOUD_RELAY_FILE_NAME = "sync-cloud-relay.json";

/**
 * The owner's ADE Relay setting for this computer, beside the identity file.
 *
 * Kept out of the identity file on purpose: that file is rewritten under a
 * lock with a backup copy, and a preference must never be able to cost a
 * machine its key. Absent means on.
 */
export const SYNC_RELAY_PREFERENCE_FILE_NAME = "sync-relay-preference.json";

export type SyncRelayPreference = {
  enabled: boolean;
  /** ISO time of the last change; null while it is the default. */
  changedAt: string | null;
};

const IDENTITY_ROTATION_LOCK_STALE_MS = 30_000;
const IDENTITY_ROTATION_LOCK_VERSION = 1;
const IDENTITY_CONFIG_LOCK_WAIT_MS = 2_000;
const IDENTITY_CONFIG_LOCK_RETRY_MS = 10;

/**
 * Sibling copy of the identity file, rewritten after every successful write.
 *
 * A machine key is not a cache: losing it turns a known computer into a
 * stranger the account has never seen, and the row it used to own becomes a
 * phantom the owner is invited to delete — which is precisely how a live
 * MacBook got locked out of its own account. One truncated write is enough to
 * cause that, so the identity always exists in two places.
 */
const IDENTITY_BACKUP_SUFFIX = ".bak";

/**
 * Relay-claim conflicts may rotate this machine's identity at most twice a day.
 *
 * The budget used to be a closure variable, so every brain restart handed the
 * client a fresh allowance — a crash loop could mint an unbounded number of
 * machine rows, each one a phantom on the owner's roster. It is persisted for
 * exactly that reason: restarts must not forgive rotations.
 */
export const IDENTITY_ROTATION_WINDOW_MS = 24 * 60 * 60 * 1_000;
export const MAX_IDENTITY_ROTATIONS_PER_WINDOW = 2;

/** Automatic pairing repairs are bounded the same way, on a 6-hour window. */
export const PAIRING_AUTO_REPAIR_WINDOW_MS = 6 * 60 * 60 * 1_000;
export const MAX_PAIRING_AUTO_REPAIRS_PER_WINDOW = 3;

/**
 * How many retired machine keys are remembered so a server that reports
 * `supersededMachineKeys` can be recognised as confirming OUR rotation rather
 * than describing somebody else's device.
 */
const MAX_RETAINED_PREVIOUS_MACHINE_KEYS = 5;

export type SyncCloudRelayConfig = {
  /** Per-machine identifier phones dial through the relay (32 hex chars). */
  machineKey: string;
  /** HMAC secret shared with the relay for signed host/pipe upgrades. */
  secret: string;
  /** Optional override for the relay base URL (http/https). */
  relayUrl?: string;
};

/** A count of consumptions inside a rolling window, persisted with the identity. */
export type SyncCloudRelayBudget = {
  count: number;
  /** ISO start of the current window; null while the budget is untouched. */
  windowStartedAt: string | null;
  /** ISO timestamp of the most recent consumption. */
  lastAt: string | null;
};

export type SyncCloudRelayBudgetStatus = SyncCloudRelayBudget & {
  limit: number;
  windowMs: number;
  exhausted: boolean;
};

/**
 * Why this machine's identity changed. Every one of these is logged with the
 * same `identity_rotated` shape, so "where did my machine key go" is always
 * answerable from the brain log alone.
 */
export type SyncCloudRelayIdentityReason =
  /** No identity file existed — a genuinely new machine. */
  | "first_mint"
  /** Both halves were unrecoverable from the file AND its backup. */
  | "corrupt_file_remint"
  /** The machine key survived; only the HMAC secret had to be replaced. */
  | "secret_remint"
  /** The primary file was unusable and the backup supplied the identity. */
  | "recovered_from_backup"
  /** A confirmed relay claim conflict (HTTP 409) rotated the whole credential. */
  | "conflict_rotation";

export type SyncCloudRelayIdentityEvent = {
  /** The key in force before this event; null when there was none to lose. */
  previousMachineKey: string | null;
  machineKey: string;
  reason: SyncCloudRelayIdentityReason;
};

export type SyncCloudRelayRotationResult = {
  config: SyncCloudRelayConfig;
  /** False when the expected key had already moved, or the budget is spent. */
  rotated: boolean;
  /** The 24h rotation budget is spent: reconnect by hand, never mint again. */
  budgetExhausted: boolean;
  rotationsInWindow: number;
};

type SyncCloudRelayFile = Partial<SyncCloudRelayConfig> & {
  identityRotations?: unknown;
  pairingAutoRepairs?: unknown;
  previousMachineKeys?: unknown;
  /** Deprecated kill-switch fields are accepted only so old files are cleaned up. */
  enabled?: unknown;
  enabledSetByUser?: unknown;
};

/** Everything the identity file carries, as this module works with it. */
type SyncCloudRelayState = {
  config: SyncCloudRelayConfig;
  identityRotations: SyncCloudRelayBudget;
  pairingAutoRepairs: SyncCloudRelayBudget;
  previousMachineKeys: string[];
};

type ResolvedState = {
  state: SyncCloudRelayState;
  /** The identity differs from what the primary file literally held. */
  needsIdentityWrite: boolean;
  /**
   * Some half of the identity was minted in memory and exists on NO file yet.
   * False means every field came off disk, so a reader may use it before the
   * primary file has been rewritten.
   */
  identityMinted: boolean;
  needsWrite: boolean;
  event: SyncCloudRelayIdentityEvent | null;
};

type IdentityFileRead = {
  raw: SyncCloudRelayFile;
  present: boolean;
  parsed: boolean;
};

type SyncCloudRelayStoreLogger = {
  info?: (event: string, data?: Record<string, unknown>) => void;
  warn?: (event: string, data?: Record<string, unknown>) => void;
};

type RotationLockOwner = {
  version: typeof IDENTITY_ROTATION_LOCK_VERSION;
  pid: number;
  token: string;
  createdAt: string;
};

type RotationLockLease = {
  fd: number;
  owner: RotationLockOwner;
};

/** Default relay base URL: env override wins, else the deployed worker. */
export function defaultRelayUrl(): string {
  return process.env.ADE_TUNNEL_RELAY_URL?.trim() || DEFAULT_RELAY_URL;
}

/** Swaps an http(s) base URL to its ws(s) equivalent, preserving host/path. */
export function httpToWsUrl(url: string): string {
  const trimmed = url.trim().replace(/\/+$/, "");
  if (trimmed.startsWith("https://")) return `wss://${trimmed.slice("https://".length)}`;
  if (trimmed.startsWith("http://")) return `ws://${trimmed.slice("http://".length)}`;
  if (trimmed.startsWith("wss://") || trimmed.startsWith("ws://")) return trimmed;
  // Bare host → assume TLS (the deployed worker is always https).
  return `wss://${trimmed}`;
}

/**
 * The phone-facing tunnel URL. This is the single value the QR / candidate
 * integration consumes: a phone that dials it reaches this machine's brain
 * through the relay, where the normal ADE sync hello/pairing runs end-to-end.
 */
export function deriveRelayWssConnectUrl(relayUrl: string, machineKey: string): string {
  return `${httpToWsUrl(relayUrl)}/connect/${machineKey}`;
}

/** Canonical signing strings — identical to the worker's (apps/tunnel-relay). */
export function buildHostSignatureBase(machineKey: string, epoch: string, timestamp?: string): string {
  return timestamp == null
    ? `host:${machineKey}:${epoch}`
    : `host:${machineKey}:${epoch}:${timestamp}`;
}

export function buildPipeSignatureBase(machineKey: string, id: string, epoch: string, timestamp?: string): string {
  return timestamp == null
    ? `pipe:${machineKey}:${id}:${epoch}`
    : `pipe:${machineKey}:${id}:${epoch}:${timestamp}`;
}

export function signRelayHmacHex(secret: string, base: string): string {
  return createHmac("sha256", secret).update(base).digest("hex");
}

export type SyncCloudRelayStore = ReturnType<typeof createSyncCloudRelayStore>;

/**
 * The identity and preference each file resolved to, shared by every store
 * over that file in this process. The brain reads the identity for every
 * Attention build and account-directory publish, and several callers build a
 * fresh store per request; each of those used to read the file (and its
 * backup) synchronously. On Windows one such read held the brain 22 s.
 */
const identityMemo = new FileStampedMemo<SyncCloudRelayState>();
const preferenceMemo = new FileStampedMemo<SyncRelayPreference>();
/** Secrets directories this process has already created. */
const ensuredDirs = new Set<string>();
/**
 * Per identity file, the machine key whose backup this process has confirmed
 * or written. Process-wide like the memo: a store that answers from the memo
 * never reaches the synchronous `ensureBackup`, so the retry after a failed
 * backup write has to be visible to every store.
 */
const backupVerifiedFor = new Map<string, string>();
/** After a failed backup write, how long until the background check writes again. */
const BACKUP_RETRY_INTERVAL_MS = 30_000;

function emptyBudget(): SyncCloudRelayBudget {
  return { count: 0, windowStartedAt: null, lastAt: null };
}

function readIsoTimestamp(value: unknown): string | null {
  return typeof value === "string" && value.trim() && !Number.isNaN(Date.parse(value))
    ? value
    : null;
}

/**
 * A budget whose whole window is already spent, anchored at now.
 *
 * This is what an unreadable counter reads as. The limit has to be passed in
 * because the same reader serves two different allowances, and "spent" is only
 * meaningful against one of them.
 */
function spentBudget(limit: number): SyncCloudRelayBudget {
  return { count: Math.max(1, limit), windowStartedAt: new Date().toISOString(), lastAt: null };
}

/**
 * Read a persisted budget defensively, distinguishing the two ways it can fail
 * to produce a number.
 *
 * ABSENT is the ordinary case — a machine that has never rotated or repaired
 * writes no member at all (see `serializeBudget`) — and reads as empty.
 *
 * PRESENT BUT UNREADABLE is a loss, and reads as SPENT for a full window.
 * Forgiving a garbled counter is the same failure mode as not persisting it:
 * a crash loop that truncates the identity file on every boot would otherwise
 * regain its whole rotation allowance each time, which is precisely the
 * phantom-machine failure this budget was made durable to stop.
 */
function readBudget(value: unknown, lastKey: string, limit: number): SyncCloudRelayBudget {
  if (value == null) return emptyBudget();
  if (typeof value !== "object" || Array.isArray(value)) return spentBudget(limit);
  const record = value as Record<string, unknown>;
  const rawCount = record.count;
  // A literal 0 is readable and means untouched; anything that is not a
  // non-negative finite number is a counter this build cannot trust.
  if (typeof rawCount !== "number" || !Number.isFinite(rawCount) || rawCount < 0) {
    return spentBudget(limit);
  }
  const count = Math.floor(rawCount);
  const windowStartedAt = readIsoTimestamp(record.windowStartedAt);
  const lastAt = readIsoTimestamp(record[lastKey]);
  if (count === 0) return emptyBudget();
  return {
    count,
    // A count with no window would never expire; anchor it to the last
    // consumption, and failing that treat the window as starting now.
    windowStartedAt: windowStartedAt ?? lastAt ?? new Date().toISOString(),
    lastAt,
  };
}

function serializeBudget(
  budget: SyncCloudRelayBudget,
  lastKey: string,
): Record<string, unknown> | null {
  if (budget.count <= 0) return null;
  return {
    count: budget.count,
    ...(budget.windowStartedAt ? { windowStartedAt: budget.windowStartedAt } : {}),
    ...(budget.lastAt ? { [lastKey]: budget.lastAt } : {}),
  };
}

function isValidMachineKey(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{32,64}$/i.test(value);
}

function isValidSecret(value: unknown): value is string {
  return typeof value === "string" && value.length >= 32;
}

function readPreviousMachineKeys(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const keys: string[] = [];
  for (const entry of value) {
    if (!isValidMachineKey(entry) || keys.includes(entry)) continue;
    keys.push(entry);
    if (keys.length >= MAX_RETAINED_PREVIOUS_MACHINE_KEYS) break;
  }
  return keys;
}

/**
 * Persists the tunnel-relay identity next to the other sync secrets.
 * machineKey/secret are minted lazily on first read (matching the push-relay
 * store's randomBytes sizing) and the file is chmod 600.
 *
 * Two rules govern every path through this store, both bought by a production
 * lockout: an identity is never discarded when any copy on disk still holds it,
 * and every mint, rotation, or recovery leaves a log line naming what changed
 * and why.
 */
export function createSyncCloudRelayStore(args: {
  filePath: string;
  lockWaitMs?: number;
  logger?: SyncCloudRelayStoreLogger;
  /** Test seam for the rotation/auto-repair windows. */
  now?: () => number;
}) {
  const secretsDir = path.dirname(args.filePath);
  if (!ensuredDirs.has(secretsDir)) {
    fs.mkdirSync(secretsDir, { recursive: true });
    ensuredDirs.add(secretsDir);
  }
  const identityKey = path.resolve(args.filePath);
  const preferencePath = path.join(secretsDir, SYNC_RELAY_PREFERENCE_FILE_NAME);
  const preferenceKey = path.resolve(preferencePath);
  // Anything but an explicit `false` reads as on: a missing or damaged file
  // (or valid JSON that isn't an object) must not quietly cut a computer off.
  const parseRelayPreference = (text: string): SyncRelayPreference => {
    const parsed = safeJsonParse<{ enabled?: unknown; changedAt?: unknown } | null>(text, {});
    const raw = parsed && typeof parsed === "object" ? parsed : {};
    return {
      enabled: raw.enabled !== false,
      changedAt: typeof raw.changedAt === "string" ? raw.changedAt : null,
    };
  };
  /** Read on every relay eligibility check, so it is served from memory. */
  const readRelayPreference = (): SyncRelayPreference => {
    const remembered = preferenceMemo.read(preferenceKey, {
      filePath: preferencePath,
      reload: async () => parseRelayPreference((await readTextIfExists(preferencePath)) ?? ""),
    });
    if (remembered) return remembered;
    let text = "";
    try {
      text = fs.readFileSync(preferencePath, "utf8");
    } catch {
      // Missing reads as the default.
    }
    const value = parseRelayPreference(text);
    preferenceMemo.remember(preferenceKey, value);
    return value;
  };
  const rotationLockPath = `${args.filePath}.rotate.lock`;
  const backupPath = `${args.filePath}${IDENTITY_BACKUP_SUFFIX}`;
  const lockWaitMs = Math.max(0, args.lockWaitMs ?? IDENTITY_CONFIG_LOCK_WAIT_MS);
  const lockWaiter = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
  const now = args.now ?? Date.now;
  const log = args.logger;
  /** This store has checked the backup once (each new store does, as before). */
  let backupCheckedHere = false;
  let backupCheckInFlight = false;
  let lastBackupWriteFailureAt = Number.NEGATIVE_INFINITY;

  const logIdentityEvent = (event: SyncCloudRelayIdentityEvent): void => {
    // One event name for every identity transition, matching the tunnel
    // client's `identity_rotated` payload, so a single grep answers "when did
    // this machine's key change, and what changed it".
    log?.info?.("sync_cloud_relay.identity_rotated", {
      previousMachineKey: event.previousMachineKey,
      machineKey: event.machineKey,
      reason: event.reason,
    });
  };

  /**
   * Read one identity file. Unlike a `safeJsonParse(..., {})` read, a parse
   * failure is reported as a FAILURE rather than as an empty object — the
   * difference between "this machine has no identity yet" and "this machine's
   * identity is temporarily unreadable", and conflating them is what minted a
   * whole new machine out of one corrupt file.
   */
  const readFileAt = (target: string): IdentityFileRead => {
    let text: string;
    try {
      text = fs.readFileSync(target, "utf8");
    } catch {
      return { raw: {}, present: false, parsed: false };
    }
    return parseIdentityText(target, text);
  };

  /**
   * {@link readFileAt} for the memo's background check. Only a missing file
   * reads as absent; any other failure throws, so the memo keeps the identity
   * it has instead of resolving from a file it could not read.
   */
  const readFileAtAsync = async (target: string): Promise<IdentityFileRead> => {
    const text = await readTextIfExists(target);
    return text === null ? { raw: {}, present: false, parsed: false } : parseIdentityText(target, text);
  };

  const parseIdentityText = (target: string, text: string): IdentityFileRead => {
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      log?.warn?.("sync_cloud_relay.identity_file_unparsable", { file: path.basename(target) });
      return { raw: {}, present: true, parsed: false };
    }
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      log?.warn?.("sync_cloud_relay.identity_file_unparsable", { file: path.basename(target) });
      return { raw: {}, present: true, parsed: false };
    }
    return { raw: value as SyncCloudRelayFile, present: true, parsed: true };
  };

  const serialize = (state: SyncCloudRelayState): string => {
    const identityRotations = serializeBudget(state.identityRotations, "lastRotationAt");
    const pairingAutoRepairs = serializeBudget(state.pairingAutoRepairs, "lastRepairAt");
    // Optional members stay ABSENT while unused so a machine that has never
    // rotated serializes byte-for-byte like it always did.
    const fileValue = {
      machineKey: state.config.machineKey,
      secret: state.config.secret,
      ...(state.config.relayUrl ? { relayUrl: state.config.relayUrl } : {}),
      ...(identityRotations ? { identityRotations } : {}),
      ...(pairingAutoRepairs ? { pairingAutoRepairs } : {}),
      ...(state.previousMachineKeys.length > 0
        ? { previousMachineKeys: state.previousMachineKeys }
        : {}),
    };
    return `${JSON.stringify(fileValue, null, 2)}\n`;
  };

  /**
   * Atomic AND durable: 0o600 temp file, fsync, rename, then fsync the
   * directory so the rename itself survives a power loss.
   *
   * `writeFileAtomic` is the repo's one durable writer, and using it is the
   * whole point: it renames straight onto the target on every platform (libuv's
   * `MOVEFILE_REPLACE_EXISTING`), so the identity file is never briefly absent.
   * A store that deleted the target first would hand a concurrent reader with a
   * damaged primary a MISSING backup — and that reader mints a phantom machine,
   * which is the exact failure this module exists to prevent.
   */
  const writeIdentityFile = (target: string, text: string): void => {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    writeFileAtomic(target, text, { fsync: true, mode: 0o600 });
  };

  const write = (state: SyncCloudRelayState): void => {
    const text = serialize(state);
    writeIdentityFile(args.filePath, text);
    // The backup follows the primary, never leads it: a reader that falls back
    // to the backup must find the last identity that was actually in force.
    try {
      writeIdentityFile(backupPath, text);
      backupVerifiedFor.set(identityKey, state.config.machineKey);
    } catch (error) {
      backupVerifiedFor.delete(identityKey);
      log?.warn?.("sync_cloud_relay.identity_backup_write_failed", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };

  const mintIdentity = (relayUrl?: string): SyncCloudRelayConfig => ({
    machineKey: randomBytes(16).toString("hex"),
    secret: randomBytes(24).toString("hex"),
    ...(relayUrl ? { relayUrl } : {}),
  });

  const relayUrlFrom = (raw: SyncCloudRelayFile): string | undefined =>
    typeof raw.relayUrl === "string" && raw.relayUrl.trim() ? raw.relayUrl.trim() : undefined;

  /**
   * Build the live state from the primary file, falling back to the backup for
   * anything the primary cannot supply.
   *
   * The machine key is the one field that is preserved at any cost: it is kept
   * from whichever file still holds one, and only a file pair that yields none
   * at all may mint a new one. A broken secret costs a secret, never a machine.
   */
  const primaryNeedsBackup = (primary: IdentityFileRead): boolean =>
    !isValidMachineKey(primary.raw.machineKey) || !isValidSecret(primary.raw.secret);

  const resolve = (): ResolvedState => {
    const primary = readFileAt(args.filePath);
    return resolveFrom(primary, primaryNeedsBackup(primary) ? readFileAt(backupPath) : null);
  };

  /** {@link resolve} on the thread pool, for the background check of the memo. */
  const resolveAsync = async (): Promise<ResolvedState> => {
    const primary = await readFileAtAsync(args.filePath);
    return resolveFrom(primary, primaryNeedsBackup(primary) ? await readFileAtAsync(backupPath) : null);
  };

  const resolveFrom = (primary: IdentityFileRead, backup: IdentityFileRead | null): ResolvedState => {
    const primaryMachineKey = isValidMachineKey(primary.raw.machineKey)
      ? primary.raw.machineKey
      : null;
    const primarySecret = isValidSecret(primary.raw.secret) ? primary.raw.secret : null;

    const backupMachineKey = backup && isValidMachineKey(backup.raw.machineKey)
      ? backup.raw.machineKey
      : null;
    const backupSecret = backup && isValidSecret(backup.raw.secret) ? backup.raw.secret : null;

    const machineKey = primaryMachineKey ?? backupMachineKey;
    // Pair the secret with its own machine key wherever possible: a secret is
    // only meaningful for the key it was minted alongside.
    const secret = primaryMachineKey && primarySecret
      ? primarySecret
      : machineKey && machineKey === backupMachineKey && backupSecret
        ? backupSecret
        : null;

    const source: SyncCloudRelayFile = machineKey && machineKey === primaryMachineKey
      ? primary.raw
      : backup?.raw ?? primary.raw;
    const fallbackSource = source === primary.raw ? backup?.raw ?? {} : primary.raw;

    const relayUrl = relayUrlFrom(source) ?? relayUrlFrom(fallbackSource);
    const identityRotations = readBudget(
      source.identityRotations ?? fallbackSource.identityRotations,
      "lastRotationAt",
      MAX_IDENTITY_ROTATIONS_PER_WINDOW,
    );
    const pairingAutoRepairs = readBudget(
      source.pairingAutoRepairs ?? fallbackSource.pairingAutoRepairs,
      "lastRepairAt",
      MAX_PAIRING_AUTO_REPAIRS_PER_WINDOW,
    );
    let previousMachineKeys = readPreviousMachineKeys(
      source.previousMachineKeys ?? fallbackSource.previousMachineKeys,
    );

    let event: SyncCloudRelayIdentityEvent | null = null;
    let identityMinted = false;
    let config: SyncCloudRelayConfig;
    if (machineKey && secret) {
      config = { machineKey, secret, ...(relayUrl ? { relayUrl } : {}) };
      if (!primaryMachineKey) {
        event = { previousMachineKey: null, machineKey, reason: "recovered_from_backup" };
      }
    } else if (machineKey) {
      // The machine survives; only its relay secret is replaced.
      identityMinted = true;
      config = {
        machineKey,
        secret: mintIdentity().secret,
        ...(relayUrl ? { relayUrl } : {}),
      };
      event = {
        previousMachineKey: machineKey,
        machineKey,
        reason: primaryMachineKey ? "secret_remint" : "recovered_from_backup",
      };
    } else {
      const minted = mintIdentity(relayUrl);
      identityMinted = true;
      config = minted;
      // A file that exists but yields nothing is a LOSS, not a new machine, and
      // it is logged as such so the roster phantom it may create is explainable.
      const lost = primary.present || backup?.present === true;
      event = {
        previousMachineKey: null,
        machineKey: minted.machineKey,
        reason: lost ? "corrupt_file_remint" : "first_mint",
      };
      previousMachineKeys = [];
    }

    const needsIdentityWrite = primary.raw.machineKey !== config.machineKey
      || primary.raw.secret !== config.secret;
    const hasDeprecatedKillSwitchFields = Object.prototype.hasOwnProperty.call(primary.raw, "enabled")
      || Object.prototype.hasOwnProperty.call(primary.raw, "enabledSetByUser");
    return {
      state: { config, identityRotations, pairingAutoRepairs, previousMachineKeys },
      needsIdentityWrite,
      identityMinted,
      needsWrite: needsIdentityWrite || hasDeprecatedKillSwitchFields || !primary.parsed,
      event,
    };
  };

  const readRotationLock = (): { owner: RotationLockOwner | null; text: string; ageMs: number } | null => {
    try {
      const text = fs.readFileSync(rotationLockPath, "utf8");
      const raw = safeJsonParse<Partial<RotationLockOwner>>(text, {});
      const owner = raw.version === IDENTITY_ROTATION_LOCK_VERSION
        && typeof raw.pid === "number" && Number.isInteger(raw.pid) && raw.pid > 0
        && typeof raw.token === "string" && raw.token.length >= 16
        && typeof raw.createdAt === "string"
        ? raw as RotationLockOwner
        : null;
      return {
        owner,
        text,
        ageMs: Math.max(0, Date.now() - fs.statSync(rotationLockPath).mtimeMs),
      };
    } catch {
      return null;
    }
  };

  const isPidAlive = (pid: number): boolean => {
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code !== "ESRCH";
    }
  };

  const acquireRotationLock = (): RotationLockLease | null => {
    const owner: RotationLockOwner = {
      version: IDENTITY_ROTATION_LOCK_VERSION,
      pid: process.pid,
      token: randomBytes(16).toString("hex"),
      createdAt: new Date().toISOString(),
    };
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const fd = fs.openSync(rotationLockPath, "wx", 0o600);
        try {
          fs.writeFileSync(fd, `${JSON.stringify(owner)}\n`, "utf8");
          fs.fsyncSync(fd);
          return { fd, owner };
        } catch (error) {
          fs.closeSync(fd);
          try {
            fs.unlinkSync(rotationLockPath);
          } catch {
            // Preserve the original lock-write failure.
          }
          throw error;
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        if (attempt > 0) return null;
        const existing = readRotationLock();
        if (!existing) continue;
        if (existing.owner && isPidAlive(existing.owner.pid)) return null;
        if (!existing.owner && existing.ageMs < IDENTITY_ROTATION_LOCK_STALE_MS) return null;
        const latest = readRotationLock();
        if (!latest || latest.text !== existing.text) return null;
        try {
          fs.unlinkSync(rotationLockPath);
        } catch (unlinkError) {
          if ((unlinkError as NodeJS.ErrnoException).code !== "ENOENT") return null;
        }
      }
    }
    return null;
  };

  const acquireRotationLockWithWait = (waitMs: number): RotationLockLease | null => {
    const deadline = Date.now() + Math.max(0, waitMs);
    while (true) {
      const lease = acquireRotationLock();
      if (lease) return lease;
      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) return null;
      Atomics.wait(lockWaiter, 0, 0, Math.min(IDENTITY_CONFIG_LOCK_RETRY_MS, remainingMs));
    }
  };

  const releaseRotationLock = (lease: RotationLockLease): void => {
    try {
      fs.closeSync(lease.fd);
    } finally {
      const current = readRotationLock();
      if (current?.owner?.token === lease.owner.token) {
        try {
          fs.unlinkSync(rotationLockPath);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
            // Cleanup is best effort; a later owner can reap this dead PID lock.
          }
        }
      }
    }
  };

  const busyError = (): Error =>
    new Error(`The ${BRAND.NAME} Relay configuration is being updated by another live ${BRAND.NAME} process.`);

  /**
   * The best answer a reader may have while ANOTHER process owns the rotation
   * lock and this one therefore cannot persist anything.
   *
   * A MINTED identity — a first mint, a remint out of two dead files, or a
   * replacement secret — exists nowhere but this process's memory, and the
   * process holding the lock may be about to write a different one. Handing
   * that out would put a machine key on the wire that never lands on disk, so
   * the read fails loudly instead.
   *
   * An identity RECOVERED from the `.bak` sibling is a different thing: every
   * field of it is already on disk, and it is the same identity the lock holder
   * itself will resolve. Refusing it turned "the primary file is damaged and
   * another ADE is busy" into a hard failure of every status accessor —
   * `getConfig`, `getRelayUrl`, `getRelayWssUrl` — for a machine whose identity
   * was never actually in doubt. Return it and let the rewrite of the primary
   * happen on the next uncontended read.
   */
  const stateWhileLocked = (): SyncCloudRelayState => {
    const latest = resolve();
    if (latest.needsIdentityWrite && latest.identityMinted) throw busyError();
    return latest.state;
  };

  /**
   * Roll a persisted budget forward and try to spend one unit of it.
   * `windowStartedAt` is only reset once the window has fully elapsed, so a
   * steady drip of attempts cannot keep the window open indefinitely.
   */
  const consumeBudget = (
    budget: SyncCloudRelayBudget,
    windowMs: number,
    limit: number,
  ): { budget: SyncCloudRelayBudget; allowed: boolean; countInWindow: number } => {
    const nowMs = now();
    const startedAtMs = budget.windowStartedAt ? Date.parse(budget.windowStartedAt) : Number.NaN;
    const windowExpired = !Number.isFinite(startedAtMs) || nowMs - startedAtMs >= windowMs;
    const countInWindow = windowExpired ? 0 : budget.count;
    if (countInWindow >= limit) {
      return { budget, allowed: false, countInWindow };
    }
    const nowIso = new Date(nowMs).toISOString();
    return {
      budget: {
        count: countInWindow + 1,
        windowStartedAt: windowExpired ? nowIso : budget.windowStartedAt ?? nowIso,
        lastAt: nowIso,
      },
      allowed: true,
      countInWindow: countInWindow + 1,
    };
  };

  const budgetStatus = (
    budget: SyncCloudRelayBudget,
    windowMs: number,
    limit: number,
  ): SyncCloudRelayBudgetStatus => {
    const nowMs = now();
    const startedAtMs = budget.windowStartedAt ? Date.parse(budget.windowStartedAt) : Number.NaN;
    const windowExpired = !Number.isFinite(startedAtMs) || nowMs - startedAtMs >= windowMs;
    const countInWindow = windowExpired ? 0 : budget.count;
    return {
      count: countInWindow,
      windowStartedAt: windowExpired ? null : budget.windowStartedAt,
      lastAt: budget.lastAt,
      limit,
      windowMs,
      exhausted: countInWindow >= limit,
    };
  };

  const updateState = <T>(
    update: (current: SyncCloudRelayState) => {
      state: SyncCloudRelayState;
      changed: boolean;
      event?: SyncCloudRelayIdentityEvent | null;
      result?: T;
    },
    onLocked?: () => { state: SyncCloudRelayState; result?: T },
    waitMs = lockWaitMs,
  ): { state: SyncCloudRelayState; result?: T } => {
    // The constructor makes the folder once per process; a write must not
    // fail because something removed it since.
    fs.mkdirSync(secretsDir, { recursive: true });
    const lease = acquireRotationLockWithWait(waitMs);
    if (!lease) {
      if (onLocked) return onLocked();
      throw busyError();
    }
    try {
      // Read only after acquiring the shared lock so every whole-file update
      // is based on the latest identity, relay URL, and budgets.
      const current = resolve();
      const outcome = update(current.state);
      if (current.needsWrite || outcome.changed) {
        write(outcome.state);
        // Logged only after the write lands: an event announcing an identity
        // that failed to persist would be worse than silence.
        if (current.event) logIdentityEvent(current.event);
        if (outcome.event) logIdentityEvent(outcome.event);
      }
      // What the file now holds, so every store in this process sees a
      // rotation or a repair on its very next read.
      identityMemo.remember(identityKey, outcome.state);
      return { state: outcome.state, result: outcome.result };
    } finally {
      releaseRotationLock(lease);
    }
  };

  /**
   * Make sure the backup exists and names the identity currently in force.
   * Cheap and idempotent; the in-process guard keeps it off the hot path after
   * the first read.
   */
  const backupMatches = (existing: IdentityFileRead, state: SyncCloudRelayState): boolean =>
    existing.parsed && existing.raw.machineKey === state.config.machineKey
      && existing.raw.secret === state.config.secret;

  const writeBackup = (state: SyncCloudRelayState): void => {
    try {
      writeIdentityFile(backupPath, serialize(state));
      backupVerifiedFor.set(identityKey, state.config.machineKey);
    } catch (error) {
      // Not recorded as verified, so the next read tries again.
      lastBackupWriteFailureAt = now();
      log?.warn?.("sync_cloud_relay.identity_backup_write_failed", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };

  const ensureBackup = (state: SyncCloudRelayState): void => {
    backupCheckedHere = true;
    if (backupVerifiedFor.get(identityKey) === state.config.machineKey) return;
    if (backupMatches(readFileAt(backupPath), state)) {
      backupVerifiedFor.set(identityKey, state.config.machineKey);
      return;
    }
    writeBackup(state);
  };

  /**
   * {@link ensureBackup} for a read the memo answered. The backup is read on
   * the thread pool; only a missing or stale backup costs a (synchronous,
   * durable) write, and after a failed one the next write waits
   * {@link BACKUP_RETRY_INTERVAL_MS}, so a file a scan keeps holding does not
   * put a write on every read.
   */
  const ensureBackupInBackground = (state: SyncCloudRelayState): void => {
    const verified = backupVerifiedFor.get(identityKey) === state.config.machineKey;
    if ((verified && backupCheckedHere) || backupCheckInFlight) return;
    if (!verified && now() - lastBackupWriteFailureAt < BACKUP_RETRY_INTERVAL_MS) return;
    backupCheckInFlight = true;
    backupCheckedHere = true;
    void readFileAtAsync(backupPath)
      .then((existing) => {
        if (backupMatches(existing, state)) {
          backupVerifiedFor.set(identityKey, state.config.machineKey);
          return;
        }
        // Only for the identity still in force: a rotation since this check
        // began wrote its own backup.
        if (identityMemo.peek(identityKey) !== state) return;
        writeBackup(state);
      })
      .catch(() => {
        // Unreadable now (a scan): forget that this store looked, so it looks again.
        backupCheckedHere = false;
      })
      .finally(() => {
        backupCheckInFlight = false;
      });
  };

  // Reads the file and fills in a freshly generated identity when absent,
  // persisting it so the machineKey stays stable across restarts.
  const load = (): SyncCloudRelayState => {
    const remembered = identityMemo.read(identityKey, {
      filePath: args.filePath,
      // A file that now needs a write (damaged, or minted elsewhere and not
      // yet whole) drops the memo; the next read repairs it under the lock.
      reload: async () => {
        const latest = await resolveAsync();
        return latest.needsWrite ? null : latest.state;
      },
    });
    if (remembered) {
      ensureBackupInBackground(remembered);
      return remembered;
    }
    const current = resolve();
    if (!current.needsWrite) {
      ensureBackup(current.state);
      identityMemo.remember(identityKey, current.state);
      return current.state;
    }
    return updateState<never>(
      (latest) => ({ state: latest, changed: false }),
      () => ({ state: stateWhileLocked() }),
    ).state;
  };

  return {
    getConfig(): SyncCloudRelayConfig {
      // A copy: the state is shared by every store over this file.
      return { ...load().config };
    },

    getMachineIdentity(): { machineKey: string; secret: string } {
      const { machineKey, secret } = load().config;
      return { machineKey, secret };
    },

    getRelayUrl(): string {
      return load().config.relayUrl ?? defaultRelayUrl();
    },

    setRelayUrl(relayUrl: string | null): SyncCloudRelayConfig {
      return updateState((current) => ({
        state: {
          ...current,
          config: { ...current.config, relayUrl: relayUrl?.trim() || undefined },
        },
        changed: true,
      })).state.config;
    },

    /**
     * Replaces a relay identity only when the caller is still looking at the
     * expected machine key, and only while the persisted 24-hour rotation
     * budget allows it. The exclusive sibling lock serializes brain processes
     * so exactly one confirmed-conflict recovery wins.
     *
     * The budget lives in the FILE, not in a closure: the previous in-memory
     * counter reset on every brain restart, so a restart loop could mint one
     * new machine row per boot and bury the owner's roster in phantoms.
     */
    rotateMachineIdentity(expectedMachineKey: string): SyncCloudRelayRotationResult {
      const outcome = updateState<SyncCloudRelayRotationResult>(
        (current) => {
          if (current.config.machineKey !== expectedMachineKey) {
            return {
              state: current,
              changed: false,
              result: {
                config: current.config,
                rotated: false,
                budgetExhausted: false,
                rotationsInWindow: budgetStatus(
                  current.identityRotations,
                  IDENTITY_ROTATION_WINDOW_MS,
                  MAX_IDENTITY_ROTATIONS_PER_WINDOW,
                ).count,
              },
            };
          }
          const spend = consumeBudget(
            current.identityRotations,
            IDENTITY_ROTATION_WINDOW_MS,
            MAX_IDENTITY_ROTATIONS_PER_WINDOW,
          );
          if (!spend.allowed) {
            return {
              state: current,
              changed: false,
              result: {
                config: current.config,
                rotated: false,
                budgetExhausted: true,
                rotationsInWindow: spend.countInWindow,
              },
            };
          }
          const next = mintIdentity(current.config.relayUrl);
          const previousMachineKeys = [
            current.config.machineKey,
            ...current.previousMachineKeys.filter((key) => key !== current.config.machineKey),
          ].slice(0, MAX_RETAINED_PREVIOUS_MACHINE_KEYS);
          return {
            state: {
              config: next,
              identityRotations: spend.budget,
              pairingAutoRepairs: current.pairingAutoRepairs,
              previousMachineKeys,
            },
            changed: true,
            event: {
              previousMachineKey: current.config.machineKey,
              machineKey: next.machineKey,
              reason: "conflict_rotation",
            },
            result: {
              config: next,
              rotated: true,
              budgetExhausted: spend.countInWindow >= MAX_IDENTITY_ROTATIONS_PER_WINDOW,
              rotationsInWindow: spend.countInWindow,
            },
          };
        },
        () => {
          const state = stateWhileLocked();
          return {
            state,
            result: {
              config: state.config,
              rotated: false,
              budgetExhausted: false,
              rotationsInWindow: budgetStatus(
                state.identityRotations,
                IDENTITY_ROTATION_WINDOW_MS,
                MAX_IDENTITY_ROTATIONS_PER_WINDOW,
              ).count,
            },
          };
        },
        0,
      );
      return outcome.result ?? {
        config: outcome.state.config,
        rotated: false,
        budgetExhausted: false,
        rotationsInWindow: 0,
      };
    },

    /**
     * Spend one automatic pairing repair from the persisted 6-hour budget.
     *
     * Persisted for the same reason the rotation budget is: an auto-repair loop
     * whose allowance resets on restart is a machine that hammers the account
     * directory forever, and the brain restarts far more often than six hours.
     */
    tryConsumePairingAutoRepair(): { allowed: boolean; countInWindow: number; limit: number } {
      let allowed = false;
      let countInWindow = 0;
      try {
        const outcome = updateState<{ allowed: boolean; countInWindow: number }>(
          (current) => {
            const spend = consumeBudget(
              current.pairingAutoRepairs,
              PAIRING_AUTO_REPAIR_WINDOW_MS,
              MAX_PAIRING_AUTO_REPAIRS_PER_WINDOW,
            );
            return {
              state: spend.allowed
                ? { ...current, pairingAutoRepairs: spend.budget }
                : current,
              changed: spend.allowed,
              result: { allowed: spend.allowed, countInWindow: spend.countInWindow },
            };
          },
          () => ({ state: stateWhileLocked(), result: { allowed: false, countInWindow: 0 } }),
        );
        allowed = outcome.result?.allowed ?? false;
        countInWindow = outcome.result?.countInWindow ?? 0;
      } catch {
        // A contended or unwritable store must not authorize an unbounded
        // repair loop: fail closed and let the next cycle try again.
        allowed = false;
      }
      return { allowed, countInWindow, limit: MAX_PAIRING_AUTO_REPAIRS_PER_WINDOW };
    },

    /**
     * Reconcile the directory's `supersededMachineKeys` against the keys this
     * machine actually retired, and forget the ones it confirmed.
     *
     * Returns only OUR keys. A server naming a key we never held describes some
     * other device, and acting on it would be the phantom problem in reverse.
     * Older directories send nothing, which is simply an empty answer.
     */
    confirmSupersededMachineKeys(serverKeys: readonly unknown[]): string[] {
      const claimed = readPreviousMachineKeys(serverKeys);
      if (claimed.length === 0) return [];
      const current = load();
      const confirmed = current.previousMachineKeys.filter((key) =>
        claimed.some((candidate) => candidate.toLowerCase() === key.toLowerCase()));
      if (confirmed.length === 0) return [];
      try {
        updateState((state) => ({
          state: {
            ...state,
            previousMachineKeys: state.previousMachineKeys.filter(
              (key) => !confirmed.includes(key),
            ),
          },
          changed: true,
        }));
      } catch {
        // Bookkeeping only — the confirmation is still true if the prune fails.
      }
      return confirmed;
    },

    /** The owner's ADE Relay setting for this computer. */
    getRelayPreference(): SyncRelayPreference {
      return readRelayPreference();
    },

    isRelayEnabled(): boolean {
      return readRelayPreference().enabled;
    },

    setRelayEnabled(enabled: boolean): SyncRelayPreference {
      const value: SyncRelayPreference = { enabled, changedAt: new Date(now()).toISOString() };
      writeFileAtomic(preferencePath, `${JSON.stringify(value, null, 2)}\n`, { fsync: true, mode: 0o600 });
      preferenceMemo.remember(preferenceKey, value);
      return value;
    },

    /** `wss://<host>/connect/<machineKey>` — the value the QR integration reads. */
    getRelayWssUrl(): string {
      const { relayUrl, machineKey } = load().config;
      return deriveRelayWssConnectUrl(relayUrl ?? defaultRelayUrl(), machineKey);
    },
  };
}

type SyncMachineKeyCacheEntry = {
  mtimeMs: number;
  size: number;
  value: string | null;
};

const readOnlyMachineKeyMemo = new Map<string, SyncMachineKeyCacheEntry>();

function parseMachineKeyText(raw: string, filePath: string): string | null {
  try {
    const parsed = JSON.parse(raw) as { machineKey?: unknown; machine_key?: unknown };
    const key = typeof parsed.machineKey === "string"
      ? parsed.machineKey.trim()
      : typeof parsed.machine_key === "string"
        ? parsed.machine_key.trim()
        : "";
    return key || null;
  } catch (error) {
    console.warn("[sync-relay] failed to parse machine key file:", filePath, error instanceof Error ? error.message : String(error));
    return null;
  }
}

function readCachedMachineKeyFile(filePath: string): string | null {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(filePath);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code;
    if (code !== "ENOENT" && code !== "ENOTDIR") {
      console.warn("[sync-relay] failed to stat machine key file:", filePath, error instanceof Error ? error.message : String(error));
    }
    readOnlyMachineKeyMemo.delete(filePath);
    return null;
  }
  const cached = readOnlyMachineKeyMemo.get(filePath);
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
    return cached.value;
  }
  let raw: string;
  try {
    raw = fs.readFileSync(filePath, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code;
    if (code !== "ENOENT" && code !== "ENOTDIR") {
      console.warn("[sync-relay] failed to read machine key file:", filePath, error instanceof Error ? error.message : String(error));
    }
    readOnlyMachineKeyMemo.delete(filePath);
    return null;
  }
  const value = parseMachineKeyText(raw, filePath);
  if (readOnlyMachineKeyMemo.size >= 32) {
    readOnlyMachineKeyMemo.clear();
  }
  readOnlyMachineKeyMemo.set(filePath, { mtimeMs: stat.mtimeMs, size: stat.size, value });
  return value;
}

/**
 * Read-only, stat-memoized lookup of this computer's relay machineKey from
 * `<secretsDir>/sync-cloud-relay.json` (with `.bak` fallback). Never mints a
 * new identity, and skips re-reading the file while its mtime and size hold.
 */
export function readRelayMachineKey(secretsDir: string): string | null {
  const primaryPath = path.join(secretsDir, SYNC_CLOUD_RELAY_FILE_NAME);
  const primary = readCachedMachineKeyFile(primaryPath);
  if (primary) return primary;
  return readCachedMachineKeyFile(`${primaryPath}${IDENTITY_BACKUP_SUFFIX}`);
}
