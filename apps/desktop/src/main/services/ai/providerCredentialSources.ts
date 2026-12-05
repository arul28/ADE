import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createDecipheriv, createHash } from "node:crypto";
import { isRecord, safeJsonParse } from "../shared/utils";
import { runReapedCommand } from "../shared/runReapedCommand";
import { pathKey } from "../shared/pathCompare";
import { decodeKeychainSecret } from "../providerLogins/providerLoginKeychain";

const TOKEN_REFRESH_BUFFER_MS = 5 * 60_000;
const CODEX_TOKEN_REFRESH_DAYS = 8;
const CLAUDE_CREDENTIAL_MISS_TTL_MS = 60_000;

export type LocalAuthSource =
  | "macos-keychain"
  | "claude-credentials-file"
  | "codex-auth-file"
  | "cursor-env";

export type ClaudeLocalAuthCredentials = {
  accessToken: string;
  refreshToken?: string;
  expiresAt?: number;
  plan?: string;
  source?: Extract<LocalAuthSource, "macos-keychain" | "claude-credentials-file">;
};

export type CodexLocalAuthCredentials = {
  accessToken: string;
  lastRefresh?: number;
  source?: Extract<LocalAuthSource, "codex-auth-file">;
};

function extractStringField(obj: Record<string, unknown>, ...keys: string[]): string | undefined {
  for (const key of keys) {
    if (typeof obj[key] === "string") return obj[key] as string;
  }
  return undefined;
}

function extractNumberField(obj: Record<string, unknown>, ...keys: string[]): number | undefined {
  for (const key of keys) {
    if (typeof obj[key] === "number") return obj[key] as number;
  }
  return undefined;
}

function extractTimestampField(obj: Record<string, unknown>, ...keys: string[]): number | undefined {
  for (const key of keys) {
    const value = obj[key];
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (typeof value === "string" && value.trim()) {
      const parsed = Date.parse(value);
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  return undefined;
}

function parseClaudeCredentials(
  parsed: Record<string, unknown>,
  source: ClaudeLocalAuthCredentials["source"],
): ClaudeLocalAuthCredentials | null {
  const oauth = isRecord(parsed.claudeAiOauth) ? parsed.claudeAiOauth : parsed;
  const token = extractStringField(oauth, "accessToken", "access_token");
  if (!token) return null;
  return {
    accessToken: token,
    refreshToken: extractStringField(oauth, "refreshToken", "refresh_token"),
    expiresAt: extractNumberField(oauth, "expiresAt", "expires_at"),
    plan: extractStringField(oauth, "plan", "subscriptionType", "rateLimitTier", "rate_limit_tier"),
    source,
  };
}

function parseCodexCredentials(parsed: Record<string, unknown>): CodexLocalAuthCredentials | null {
  const tokens = isRecord(parsed.tokens) ? parsed.tokens : parsed;
  const token = extractStringField(tokens, "access_token", "accessToken");
  if (!token) return null;
  return {
    accessToken: token,
    lastRefresh: extractTimestampField(parsed, "last_refresh", "lastRefresh"),
    source: "codex-auth-file",
  };
}

export type ClaudeCredentialReadOptions = {
  /** Keychain reads can display macOS UI. Automatic/background callers must disable them. */
  allowKeychain?: boolean;
  /**
   * When true, a recent miss does not short-circuit the read. User refreshes
   * pass true. Background polls leave it false so a missing login is not
   * re-probed on every cadence tick.
   */
  skipMissCache?: boolean;
  /**
   * One ADE provider account's config directory (`CLAUDE_CONFIG_DIR`).
   *
   * Absent means this machine's DEFAULT account, and that path is byte-for-byte
   * what this module has always done: `~/.claude/.credentials.json` plus the
   * macOS Keychain. Present means "read exactly this directory and nothing
   * else" — a second login must never fall back to the first one's token. On
   * macOS that includes the Keychain item Claude Code namespaces with this
   * directory (see {@link claudeKeychainServiceName}).
   */
  configHome?: string;
  /**
   * When true, an `"expired"` read also includes the expired token's
   * `accessToken` so callers that run a follow-up CLI refresh have an exact
   * pre-attempt baseline for detecting concurrent sign-ins.
   */
  includeExpiredAccessToken?: boolean;
};

/**
 * The macOS Keychain item Claude Code files one account's OAuth credentials in.
 *
 * The Keychain has no notion of a config directory, so Claude Code namespaces
 * the item itself: the default login is the bare `Claude Code-credentials`, and
 * a `CLAUDE_CONFIG_DIR` login appends the first 8 hex characters of the SHA-256
 * of that directory (`Claude Code-credentials-ceba6810` for
 * `/Users/…/provider-homes/claude/1028`). A scoped account on macOS commonly
 * has NO `<configHome>/.credentials.json` — the Keychain item is the only place
 * its login exists — so ADE has to derive the same name to read the login the
 * CLI actually wrote. Pass a config directory the CLI never signed in, and the
 * lookup simply misses; it can never return the default account's token.
 */
export function claudeKeychainServiceName(configHome?: string): string {
  const scoped = configHome?.trim();
  if (!scoped) return "Claude Code-credentials";
  const digest = createHash("sha256").update(path.resolve(scoped)).digest("hex").slice(0, 8);
  return `Claude Code-credentials-${digest}`;
}

/** The account name Claude Code uses when the user name has other characters. */
const CLAUDE_KEYCHAIN_FALLBACK_ACCOUNT = "claude-code-user";

/**
 * The Keychain account Claude Code files its login under: `$USER`, else the
 * OS user name, and `claude-code-user` when that has characters outside
 * `[A-Za-z0-9._-]`. Claude Code reads and writes with this account, so ADE
 * must look up the same pair. A lookup by service name alone returns
 * whichever item macOS finds first, and a stray item under another account
 * (one named "unknown" was seen) then signs a working login out.
 */
export function claudeKeychainAccountName(env: NodeJS.ProcessEnv = process.env): string {
  let name: string;
  try {
    name = env.USER || os.userInfo().username;
  } catch {
    return CLAUDE_KEYCHAIN_FALLBACK_ACCOUNT;
  }
  return /^[a-zA-Z0-9._-]+$/.test(name) ? name : CLAUDE_KEYCHAIN_FALLBACK_ACCOUNT;
}

/**
 * Where one account's OAuth credentials live.
 *
 * Deliberately NOT `claudeConfigHome()` for the default account: that helper
 * honours `CLAUDE_CONFIG_DIR`, and adopting it here would silently move the
 * default account's credential file on every install that sets the variable.
 * The default account keeps today's fixed path; a scoped account names its own.
 */
function claudeCredentialsFile(configHome?: string): string {
  const scoped = configHome?.trim();
  return scoped
    ? path.join(path.resolve(scoped), ".credentials.json")
    : path.join(os.homedir(), ".claude", ".credentials.json");
}

/**
 * Cache identity for one account's credentials.
 *
 * `""` is the default account. Scoped accounts fold through `pathKey` so
 * Windows and macOS spellings of one directory share an entry instead of
 * caching the same token twice under two keys.
 */
function claudeCacheKey(configHome?: string): string {
  const scoped = configHome?.trim();
  return scoped ? pathKey(path.resolve(scoped)) : "";
}

/** `security find-generic-password` exit code for "no such item". */
const KEYCHAIN_ITEM_NOT_FOUND_EXIT = 44;
const CLAUDE_OVERFLOW_KEY_BYTES = 32;
const CLAUDE_OVERFLOW_IV_BYTES = 12;
const CLAUDE_OVERFLOW_AUTH_TAG_BYTES = 16;

type ClaudeOverflowPointer =
  | { valid: true; slot: "a" | "b"; key: Buffer; organizationUuid?: string }
  | { valid: false };

function extractClaudeKeychainOverflowPointer(parsed: Record<string, unknown>): ClaudeOverflowPointer | null {
  if (!("keychainOverflow" in parsed) || parsed.keychainOverflow == null) return null;
  const ptr = parsed.keychainOverflow;
  if (!isRecord(ptr)) return { valid: false };
  if ((ptr.slot !== "a" && ptr.slot !== "b") || typeof ptr.key !== "string") return { valid: false };
  const key = Buffer.from(ptr.key, "base64");
  if (key.length !== CLAUDE_OVERFLOW_KEY_BYTES) return { valid: false };
  return {
    valid: true,
    slot: ptr.slot,
    key,
    ...(typeof ptr.organizationUuid === "string" ? { organizationUuid: ptr.organizationUuid } : {}),
  };
}

function decryptClaudeOverflowSections(key: Buffer, sealedText: string): Record<string, unknown> | null {
  const trimmed = sealedText.trim();
  if (!trimmed) return null;
  // `security -w` prints plain base64 for printable ASCII, OR hex when the
  // stored bytes contain a trailing newline or non-ASCII byte. Because hex
  // digits are a subset of base64 characters, try both representations and
  // accept ONLY a candidate that passes AES-256-GCM authentication.
  const candidates: string[] = [];
  if (/^[A-Za-z0-9+/=\s]+$/.test(trimmed)) candidates.push(trimmed);
  if (/^(?:[0-9a-fA-F]{2})+$/.test(trimmed)) {
    const unhexed = Buffer.from(trimmed, "hex").toString("utf8").trim();
    if (/^[A-Za-z0-9+/=\s]+$/.test(unhexed)) candidates.push(unhexed);
  }
  for (const base64Text of candidates) {
    try {
      const sealed = Buffer.from(base64Text, "base64");
      if (sealed.length < CLAUDE_OVERFLOW_IV_BYTES + CLAUDE_OVERFLOW_AUTH_TAG_BYTES) continue;
      const iv = sealed.subarray(0, CLAUDE_OVERFLOW_IV_BYTES);
      const authTag = sealed.subarray(sealed.length - CLAUDE_OVERFLOW_AUTH_TAG_BYTES);
      const ciphertext = sealed.subarray(CLAUDE_OVERFLOW_IV_BYTES, sealed.length - CLAUDE_OVERFLOW_AUTH_TAG_BYTES);
      const decipher = createDecipheriv("aes-256-gcm", key, iv, { authTagLength: CLAUDE_OVERFLOW_AUTH_TAG_BYTES });
      decipher.setAuthTag(authTag);
      const plaintext = decipher.update(ciphertext, undefined, "utf8") + decipher.final("utf8");
      const parsed = JSON.parse(plaintext) as unknown;
      if (isRecord(parsed)) return parsed;
    } catch {
      // Try next candidate representation.
    }
  }
  return null;
}

async function resolveClaudeKeychainOverflowCredentials(
  service: string,
  account: string,
  mainParsed: Record<string, unknown>,
  pointer: ClaudeOverflowPointer,
): Promise<{ resolved: true; credentials: ClaudeLocalAuthCredentials | null } | { resolved: false }> {
  if (!pointer.valid) return { resolved: false };
  const overflowService = `${service}-overflow-${pointer.slot}`;
  const overflowArgs = ["find-generic-password", "-a", account, "-s", overflowService, "-w"];
  const readKey = `overflow\0${overflowArgs.join("\0")}`;
  try {
    const overflowRes = await coalesceInFlight(inFlightKeychainReads, readKey, () => (
      runReapedCommand("/usr/bin/security", overflowArgs, { timeoutMs: 5_000, maxBuffer: 1024 * 1024 })
    ));
    if (overflowRes.exitCode !== 0 || !overflowRes.stdout.trim()) return { resolved: false };
    const sections = decryptClaudeOverflowSections(pointer.key, overflowRes.stdout);
    if (!sections) return { resolved: false };
    if (pointer.organizationUuid !== undefined && pointer.organizationUuid !== mainParsed.organizationUuid) {
      return { resolved: false };
    }
    return {
      resolved: true,
      credentials: parseClaudeCredentials(sections, "macos-keychain"),
    };
  } catch {
    return { resolved: false };
  }
}

/**
 * Keychain answers that only a keychain write can change, kept while the
 * login keychain file is unchanged.
 *
 * The provider status runs `security` for Claude's login on every rebuild
 * (once to read the item, and once more for its attributes when the read
 * found nothing), each a process of its own. Adding, changing or deleting an
 * item writes `login.keychain-db`, which moves its `ino`/`mtime`/`size`, so
 * while that stat holds a "no such item" (and an attribute probe's "present")
 * is still the answer. A secret is never kept here, failures (a locked
 * keychain, a timeout) are never kept, and an answer older than
 * {@link KEYCHAIN_ANSWER_MAX_AGE_MS} is asked again in any case.
 */
const KEYCHAIN_ANSWER_MAX_AGE_MS = 10 * 60_000;
type KeychainAnswer = { stamp: string; exitCode: number; atMs: number };
const keychainAnswers = new Map<string, KeychainAnswer>();
const inFlightKeychainProbes = new Map<string, Promise<"present" | "absent" | "unreadable">>();
const inFlightKeychainReads = new Map<string, Promise<{ exitCode: number | null; stdout: string; stderr: string }>>();
let inFlightUnlockCheck: Promise<"unlocked" | "locked" | "unreadable"> | null = null;

async function coalesceInFlight<T>(
  map: Map<string, Promise<T>>,
  key: string,
  run: () => Promise<T>,
): Promise<T> {
  const existing = map.get(key);
  if (existing) return existing;
  const promise = run();
  map.set(key, promise);
  try {
    return await promise;
  } finally {
    if (map.get(key) === promise) map.delete(key);
  }
}

/**
 * Checks `kSecUnlockStateStatus` (bit 0) on the user's default macOS keychain
 * via `SecKeychainGetStatus`. Never prompts `SecurityAgent`, never reads any
 * secret, and distinguishes a locked or unresponsive `securityd` (where
 * attribute-only `security find-generic-password` still returns exit 0 because
 * metadata is unencrypted) from an unlocked keychain.
 */
const MACOS_KEYCHAIN_UNLOCK_CHECK_JXA = [
  'ObjC.import("Security");',
  "const ref = Ref();",
  "const st = Ref();",
  "const r1 = $.SecKeychainCopyDefault(ref);",
  "if (r1 !== 0) { 'unreadable'; } else {",
  "  const r2 = $.SecKeychainGetStatus(ref[0], st);",
  "  if (r2 !== 0) { 'unreadable'; } else { (st[0] & 1) !== 0 ? 'unlocked' : 'locked'; }",
  "}",
].join(" ");

export async function probeMacosLoginKeychainUnlockState(): Promise<"unlocked" | "locked" | "unreadable"> {
  if (process.platform !== "darwin") return "unlocked";
  if (inFlightUnlockCheck) return inFlightUnlockCheck;
  const run = (async (): Promise<"unlocked" | "locked" | "unreadable"> => {
    const result = await runReapedCommand(
      "/usr/bin/osascript",
      ["-l", "JavaScript", "-e", MACOS_KEYCHAIN_UNLOCK_CHECK_JXA],
      { timeoutMs: 3_000, maxBuffer: 16 * 1024 },
    );
    if (result.exitCode !== 0) return "unreadable";
    const verdict = result.stdout.trim();
    if (verdict === "unlocked" || verdict === "locked" || verdict === "unreadable") return verdict;
    return "unreadable";
  })();
  inFlightUnlockCheck = run;
  try {
    return await run;
  } finally {
    if (inFlightUnlockCheck === run) inFlightUnlockCheck = null;
  }
}

function loginKeychainStamp(): string | null {
  try {
    const stat = fs.statSync(path.join(os.homedir(), "Library", "Keychains", "login.keychain-db"));
    return `${stat.ino}:${stat.mtimeMs}:${stat.size}`;
  } catch {
    return null;
  }
}

function keptKeychainAnswer(key: string): number | null {
  const kept = keychainAnswers.get(key);
  if (!kept) return null;
  if (Date.now() - kept.atMs >= KEYCHAIN_ANSWER_MAX_AGE_MS || loginKeychainStamp() !== kept.stamp) {
    keychainAnswers.delete(key);
    return null;
  }
  return kept.exitCode;
}

function keepKeychainAnswer(key: string, stampBefore: string | null, exitCode: number): void {
  // The stamp is read before `security` runs: a write that lands while it
  // runs moves the stamp, and the next read asks again.
  if (stampBefore === null) return;
  keychainAnswers.set(key, { stamp: stampBefore, exitCode, atMs: Date.now() });
}

/** Drops every kept keychain answer (tests, and a sign-in ADE itself started). */
export function clearKeptKeychainAnswers(): void {
  keychainAnswers.clear();
}

export type ProbeClaudeKeychainOptions = {
  /** Skip the file-stat cache so a freshly locked keychain is never masked by a prior "present" read. */
  bypassCache?: boolean;
  /** Verify the default login keychain is currently unlocked (non-prompting `SecKeychainGetStatus`). */
  checkUnlocked?: boolean;
};

/**
 * Whether Claude's login item can be read from the macOS keychain right now:
 * `present`, `absent` (really signed out), or `unreadable` (the keychain is
 * locked or did not answer, as when `securityd` crashed or waits on an
 * unanswered password dialog). Reads the item's attributes only, never the
 * secret. Not macOS: `present`.
 */
export async function probeClaudeKeychainLogin(
  configHome?: string,
  options?: ProbeClaudeKeychainOptions,
): Promise<"present" | "absent" | "unreadable"> {
  if (process.platform !== "darwin") return "present";
  const args = ["find-generic-password", "-a", claudeKeychainAccountName(), "-s", claudeKeychainServiceName(configHome)];
  const answerKey = `attributes\0${args.join("\0")}`;
  const bypassCache = options?.bypassCache === true;
  const checkUnlocked = options?.checkUnlocked === true;

  let itemStatus: "present" | "absent" | "unreadable";
  const kept = !bypassCache ? keptKeychainAnswer(answerKey) : null;
  if (kept !== null) {
    itemStatus = kept === 0 ? "present" : "absent";
  } else {
    itemStatus = await coalesceInFlight(inFlightKeychainProbes, answerKey, async () => {
      const stampBefore = loginKeychainStamp();
      const result = await runReapedCommand("/usr/bin/security", args, { timeoutMs: 3_000, maxBuffer: 64 * 1024 });
      if (result.exitCode === 0 || result.exitCode === KEYCHAIN_ITEM_NOT_FOUND_EXIT) {
        keepKeychainAnswer(answerKey, stampBefore, result.exitCode);
      }
      if (result.exitCode === 0) return "present";
      if (result.exitCode === KEYCHAIN_ITEM_NOT_FOUND_EXIT) return "absent";
      return "unreadable";
    });
  }
  // Check unlock state ONLY after confirming a Claude keychain item exists:
  // metadata reads return exit 44 ("absent") even while locked, so signed-out
  // or API-key users on a locked/headless Mac must stay "absent", not "unreadable".
  if (itemStatus === "present" && checkUnlocked) {
    const unlockState = await probeMacosLoginKeychainUnlockState();
    if (unlockState !== "unlocked") return "unreadable";
  }
  return itemStatus;
}

export type ClaudeKeychainSecretProbe =
  | { state: "readable"; accessToken?: string }
  | { state: "absent" }
  | { state: "unreadable" };

/**
 * Verifies whether this Claude account's macOS Keychain secret is currently
 * readable, genuinely absent (exit 44), or unreadable (locked Keychain, ACL
 * denial, timeout, or unresolvable overflow pointer).
 *
 * Checks attributes and unlock status first so a locked Keychain never opens a
 * `SecurityAgent` prompt, then performs a live `-w` secret read only when the
 * item is present in an unlocked Keychain. Not macOS: `{ state: "readable" }`.
 */
export async function probeClaudeKeychainSecret(
  configHome?: string,
): Promise<ClaudeKeychainSecretProbe> {
  if (process.platform !== "darwin") return { state: "readable" };
  const attrState = await probeClaudeKeychainLogin(configHome, { bypassCache: true, checkUnlocked: true });
  if (attrState === "unreadable") return { state: "unreadable" };
  if (attrState === "absent") return { state: "absent" };

  const service = claudeKeychainServiceName(configHome);
  const account = claudeKeychainAccountName();
  const secretArgs = ["find-generic-password", "-a", account, "-s", service, "-w"];
  const readKey = `probe-secret\0${secretArgs.join("\0")}`;
  try {
    const res = await coalesceInFlight(inFlightKeychainReads, readKey, () => (
      runReapedCommand("/usr/bin/security", secretArgs, { timeoutMs: 5_000, maxBuffer: 1024 * 1024 })
    ));
    if (res.exitCode === KEYCHAIN_ITEM_NOT_FOUND_EXIT) return { state: "absent" };
    if (res.exitCode !== 0) return { state: "unreadable" };
    if (!res.stdout.trim()) return { state: "readable" };

    const decoded = decodeKeychainSecret(Buffer.from(res.stdout, "utf8"));
    const rawJson = decoded ? decoded.toString("utf8") : res.stdout.trim();
    const mainParsed = safeJsonParse<Record<string, unknown>>(rawJson, {});
    let creds = parseClaudeCredentials(mainParsed, "macos-keychain");
    if (!creds) {
      const pointer = extractClaudeKeychainOverflowPointer(mainParsed);
      if (pointer) {
        const overflow = await resolveClaudeKeychainOverflowCredentials(service, account, mainParsed, pointer);
        if (!overflow.resolved) return { state: "unreadable" };
        creds = overflow.credentials;
      }
    }
    return { state: "readable", ...(creds?.accessToken ? { accessToken: creds.accessToken } : {}) };
  } catch {
    return { state: "unreadable" };
  }
}

type ClaudeCredentialSourceRead = {
  credentials: ClaudeLocalAuthCredentials | null;
  /**
   * The Keychain read failed for a reason other than "no such item": the 5 s
   * timeout, a locked Keychain, a cancelled prompt. A miss after that says
   * nothing about the login.
   */
  keychainFailed: boolean;
};

async function readClaudeCredentialSource(
  options: ClaudeCredentialReadOptions,
): Promise<ClaudeCredentialSourceRead> {
  let keychainFailed = false;
  // Claude Code stores OAuth credentials in the macOS Keychain, one item per
  // config directory. Reading the item named after THIS account's directory is
  // what keeps a scoped login readable (and parseable) without ever handing it
  // another account's token; the default account keeps the bare item. Windows
  // and Linux never had this branch — the CLI writes a credentials file in the
  // config home there, which is the fallback below.
  if (process.platform === "darwin" && options.allowKeychain !== false) {
    const service = claudeKeychainServiceName(options.configHome);
    const secretArgs = ["find-generic-password", "-a", claudeKeychainAccountName(), "-s", service, "-w"];
    const missKey = `secret\0${secretArgs.join("\0")}`;
    try {
      // Only "no such item" is kept (see `keychainAnswers`); a found item is
      // read again each time, since its secret is never kept here. Capture
      // `stampBefore` and cache exit-44 inside the leader promise so coalesced
      // callers never stamp a stale miss onto a post-sign-in keychain file.
      const keptMiss = keptKeychainAnswer(missKey);
      const result = keptMiss !== null
        ? { exitCode: KEYCHAIN_ITEM_NOT_FOUND_EXIT, stdout: "", stderr: "" }
        : await coalesceInFlight(inFlightKeychainReads, missKey, async () => {
          const stampBefore = loginKeychainStamp();
          const res = await runReapedCommand("/usr/bin/security", secretArgs, { timeoutMs: 5_000, maxBuffer: 1024 * 1024 });
          if (res.exitCode === KEYCHAIN_ITEM_NOT_FOUND_EXIT) {
            keepKeychainAnswer(missKey, stampBefore, KEYCHAIN_ITEM_NOT_FOUND_EXIT);
          }
          return res;
        });
      if (result.exitCode === 0 && result.stdout.trim()) {
        // `security -w` prints hex when the secret contains non-ASCII bytes or
        // newlines; decode before parsing so valid long/UTF-8 logins still read.
        const decoded = decodeKeychainSecret(Buffer.from(result.stdout, "utf8"));
        const rawJson = decoded ? decoded.toString("utf8") : result.stdout.trim();
        const mainParsed = safeJsonParse<Record<string, unknown>>(rawJson, {});
        let credentials = parseClaudeCredentials(mainParsed, "macos-keychain");
        if (!credentials) {
          const pointer = extractClaudeKeychainOverflowPointer(mainParsed);
          if (pointer) {
            const overflow = await resolveClaudeKeychainOverflowCredentials(
              service,
              claudeKeychainAccountName(),
              mainParsed,
              pointer,
            );
            if (!overflow.resolved) {
              // Pointer-only login whose overflow part could not be read or
              // decrypted: treat as unreadable rather than `signed_out`.
              keychainFailed = true;
            } else {
              credentials = overflow.credentials;
            }
          }
        }
        if (credentials) {
          // The Keychain holds the CLI's live login while the credentials file
          // can be a stale leftover from an older install. Cache every valid
          // Keychain read — under its own account — so background pollers
          // (which must not touch the Keychain) can reuse it instead of the
          // possibly-dead file token.
          if (!isClaudeTokenExpiredOrExpiring(credentials)) {
            cacheClaudeCredentials(credentials, options.configHome);
          }
          return { credentials, keychainFailed: false };
        }
      } else if (result.exitCode !== 0 && result.exitCode !== KEYCHAIN_ITEM_NOT_FOUND_EXIT) {
        // Includes a timeout or a failed start (exit code null).
        keychainFailed = true;
      }
    } catch {
      // Fall back to the local credentials file.
      keychainFailed = true;
    }
  }

  const credentialsPath = claudeCredentialsFile(options.configHome);
  try {
    const raw = await fs.promises.readFile(credentialsPath, "utf8");
    return {
      credentials: parseClaudeCredentials(
        safeJsonParse<Record<string, unknown>>(raw, {}),
        "claude-credentials-file",
      ),
      keychainFailed,
    };
  } catch {
    return { credentials: null, keychainFailed };
  }
}

export type ClaudeCredentialsFileProbe =
  | { state: "readable"; accessToken?: string }
  | { state: "absent" }
  | { state: "unreadable"; errorCode: string };

/**
 * Probes Claude's `.credentials.json` file, distinguishing a genuine missing
 * file (`ENOENT`/`ENOTDIR` -> `"absent"`), a valid JSON file (`"readable"`,
 * including `{}`), and an unreadable or malformed/partial file
 * (`EACCES`/`EBUSY`/`EIO`/`INVALID_JSON` -> `"unreadable"` with a sanitized
 * error code — never paths or credential contents).
 */
export async function probeClaudeCredentialsFile(
  configHome?: string,
): Promise<ClaudeCredentialsFileProbe> {
  const credentialsPath = claudeCredentialsFile(configHome);
  try {
    const raw = await fs.promises.readFile(credentialsPath, "utf8");
    const parsed = JSON.parse(raw) as unknown;
    if (!isRecord(parsed)) return { state: "unreadable", errorCode: "INVALID_JSON" };
    const creds = parseClaudeCredentials(parsed, "claude-credentials-file");
    return { state: "readable", ...(creds?.accessToken ? { accessToken: creds.accessToken } : {}) };
  } catch (error) {
    if (error instanceof SyntaxError) return { state: "unreadable", errorCode: "INVALID_JSON" };
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (code === "ENOENT" || code === "ENOTDIR") return { state: "absent" };
    return {
      state: "unreadable",
      errorCode: typeof code === "string" && /^[A-Z0-9_]+$/.test(code) ? code : "READ_ERROR",
    };
  }
}

export async function readClaudeCredentials(
  options: ClaudeCredentialReadOptions = {},
): Promise<ClaudeLocalAuthCredentials | null> {
  return (await readClaudeCredentialSource(options)).credentials;
}

export function isClaudeTokenExpiredOrExpiring(creds: ClaudeLocalAuthCredentials): boolean {
  if (!creds.expiresAt) return false;
  return Date.now() + TOKEN_REFRESH_BUFFER_MS >= creds.expiresAt;
}

/**
 * Cached credentials PER ACCOUNT config home.
 *
 * One slot used to be enough because the machine had one Claude login. It no
 * longer is: a shared slot hands whichever account polled first its token to
 * whichever account polls next, which reads as "both accounts have the same
 * quota" and, worse, sends one account's bearer token for the other. The key is
 * the config home (see {@link claudeCacheKey}); `""` is the default account.
 */
type ClaudeCredentialCacheEntry = {
  credentials: ClaudeLocalAuthCredentials | null;
  missUntilMs: number;
  /** True when the cached credentials came from a file fallback after a Keychain secret read failed. */
  keychainFailed?: boolean;
};
const claudeCredentialCache = new Map<string, ClaudeCredentialCacheEntry>();

function claudeCacheEntry(key: string): ClaudeCredentialCacheEntry {
  const existing = claudeCredentialCache.get(key);
  if (existing) return existing;
  const created: ClaudeCredentialCacheEntry = { credentials: null, missUntilMs: 0 };
  claudeCredentialCache.set(key, created);
  return created;
}

/** Clears every account's cache. */
export function clearClaudeCredentialCache(): void {
  claudeCredentialCache.clear();
  keychainAnswers.clear();
}

/**
 * Drop only the cached access token so the next read re-reads sources.
 *
 * Scoped to one account when `configHome` is given; the default account
 * otherwise, which is what every pre-instance caller means.
 */
export function invalidateCachedClaudeCredentials(configHome?: string): void {
  claudeCredentialCache.delete(claudeCacheKey(configHome));
  // A re-read was asked for: no kept "no such item" may answer it.
  keychainAnswers.clear();
}

export function cacheClaudeCredentials(
  credentials: ClaudeLocalAuthCredentials,
  configHome?: string,
  keychainFailed = false,
): void {
  claudeCredentialCache.set(claudeCacheKey(configHome), {
    credentials,
    missUntilMs: 0,
    ...(keychainFailed ? { keychainFailed: true } : {}),
  });
}

/**
 * What one Claude account's stored login can do right now.
 *
 * - `ok`: a live access token, returned in `credentials`.
 * - `expired`: the access token expired. The login is still there, and the
 *   Claude CLI refreshes it the next time it runs on this account.
 * - `signed_out`: no login, a login the CLI already cleared, or an expired
 *   token with no refresh token to renew it.
 * - `unreadable`: the Keychain read failed, so this read proves nothing.
 */
export type ClaudeLoginRead =
  | { state: "ok"; credentials: ClaudeLocalAuthCredentials; keychainFailed?: boolean }
  /** `source` says where the expired login was found (the Keychain, or the file). */
  | { state: "expired"; source?: ClaudeLocalAuthCredentials["source"]; keychainFailed?: boolean; accessToken?: string }
  | { state: "signed_out" }
  | { state: "unreadable" };

/**
 * Reads one Claude account's login without changing it.
 *
 * ADE never refreshes a Claude token itself. Anthropic rotates the refresh
 * token on every refresh, and the CLI keeps the only saved copy. A refresh
 * here used to spend that copy and keep the new one in memory, so the CLI's
 * next refresh failed and the CLI cleared the login. An idle second account
 * lost its sign-in that way. An expired token is now a state to report: the
 * CLI refreshes it when a chat next runs on the account.
 */
export async function readClaudeLogin(
  options: ClaudeCredentialReadOptions = {},
): Promise<ClaudeLoginRead> {
  const cacheKey = claudeCacheKey(options.configHome);
  const cached = claudeCredentialCache.get(cacheKey);
  if (cached?.credentials && !isClaudeTokenExpiredOrExpiring(cached.credentials)) {
    return {
      state: "ok",
      credentials: cached.credentials,
      ...(cached.keychainFailed ? { keychainFailed: true } : {}),
    };
  }

  const skipMissCache = options.skipMissCache ?? (options.allowKeychain !== false);
  if (!skipMissCache && (cached?.missUntilMs ?? 0) > Date.now()) return { state: "signed_out" };

  const { credentials: creds, keychainFailed } = await readClaudeCredentialSource(options);
  if (!creds) {
    if (keychainFailed) return { state: "unreadable" };
    claudeCacheEntry(cacheKey).missUntilMs = Date.now() + CLAUDE_CREDENTIAL_MISS_TTL_MS;
    return { state: "signed_out" };
  }
  claudeCacheEntry(cacheKey).missUntilMs = 0;

  if (!isClaudeTokenExpiredOrExpiring(creds)) {
    cacheClaudeCredentials(creds, options.configHome, keychainFailed);
    return { state: "ok", credentials: creds, ...(keychainFailed ? { keychainFailed: true } : {}) };
  }
  const entry = claudeCacheEntry(cacheKey);
  entry.credentials = null;
  entry.keychainFailed = false;
  // Without a refresh token the CLI cannot renew it either — unless the
  // Keychain secret read itself failed, in which case the file fallback is
  // inconclusive rather than a confirmed sign-out.
  if (!creds.refreshToken) {
    return keychainFailed ? { state: "unreadable" } : { state: "signed_out" };
  }
  return {
    state: "expired",
    ...(creds.source ? { source: creds.source } : {}),
    ...(keychainFailed ? { keychainFailed: true } : {}),
    ...(options.includeExpiredAccessToken ? { accessToken: creds.accessToken } : {}),
  };
}

/**
 * `configHome` names ONE account's `CODEX_HOME`. It outranks the environment
 * variable, which describes this process's own default account — a machine with
 * several logins reads each one by passing its home, never by mutating
 * `process.env`.
 */
export async function readCodexCredentials(
  configHome?: string,
): Promise<CodexLocalAuthCredentials | null> {
  const scoped = configHome?.trim();
  const codexHome = scoped
    ? path.resolve(scoped)
    : process.env.CODEX_HOME || path.join(os.homedir(), ".codex");
  const authPath = path.join(codexHome, "auth.json");
  try {
    const raw = await fs.promises.readFile(authPath, "utf8");
    return parseCodexCredentials(safeJsonParse<Record<string, unknown>>(raw, {}));
  } catch {
    return null;
  }
}

export function isCodexTokenStale(creds: CodexLocalAuthCredentials): boolean {
  if (!creds.lastRefresh) return false;
  const ageMs = Date.now() - creds.lastRefresh;
  return ageMs > CODEX_TOKEN_REFRESH_DAYS * 24 * 60 * 60 * 1000;
}

/** Whether a saved OAuth login can still work: the one rule, shared with the sign-in sync and Settings. */
export { savedLoginUsability, type SavedLoginUsability } from "../../../shared/savedLoginUsability";

export const _testing = {
  parseClaudeCredentials,
  parseCodexCredentials,
};
