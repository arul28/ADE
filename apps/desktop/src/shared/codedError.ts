import { CLOUD_COMPUTER_MOVING_CODE, CLOUD_COMPUTER_SLEEPING_CODE } from "../../../account-directory/src/cloud/contract";
import { PRODUCT_NAME_PATTERN } from "./brandNames";
import { REMOTE_SERVICE_PATTERN } from "./runtimeErrors";

export type ParsedCodedError = {
  code?: string;
  message: string;
  rootPath?: string;
};

// Electron IPC strips custom Error properties, so the code (and, for
// project-open failures picked in the main process, the target rootPath the
// renderer never saw) travel inside the message. NUL is used as the rootPath
// delimiter because it never appears in a human-readable error message.
const ROOT_PATH_DELIMITER = String.fromCharCode(0);

/**
 * Git refused a folder that belongs to another account (safe.directory). The
 * open flow answers it with a "Trust this folder?" prompt; see
 * `trustGitSafeDirectory` in the main process.
 */
export const GIT_UNTRUSTED_FOLDER_CODE = "git_untrusted_folder";

/**
 * The brain refused to open a project because opening it froze ADE until its
 * freeze guard restarted it, more than once: the folder's drive is too slow
 * for ADE (`apps/ade-cli/src/services/projects/projectOpenStrikes.ts`). The
 * message names the project and the wait; Try again clears the refusal.
 */
export const PROJECT_FOLDER_TOO_SLOW_CODE = "project_folder_too_slow";

export function codedError<TCode extends string>(message: string, code: TCode): Error & { code: TCode } {
  return Object.assign(new Error(message), { code });
}

/** Whether `error` carries `code`, as a `codedError` with that code does. */
export function isCodedError(error: unknown, code: string): boolean {
  return (error as { code?: unknown })?.code === code;
}

/**
 * libuv can only name the errnos it has a mapping for. macOS returns EDEADLK
 * (errno 11) for a File-Provider read it cannot satisfy, which libuv does not
 * map, so the error reaches us as the uninterpretable "Unknown system error
 * -11: Unknown system error -11, read". Anything in that shape is a raw
 * platform failure, never a verdict a service authored.
 */
export const UNKNOWN_SYSTEM_ERRNO_PATTERN = /unknown system error\s+-?\d+/i;

/** libuv/POSIX errno codes: `ENOENT`, `EDEADLK`, `ECONNRESET`, … */
const ERRNO_CODE_PATTERN = /^E[A-Z0-9]+$/;

/**
 * Node's own internal codes: `ERR_MODULE_NOT_FOUND`, `ERR_FS_EISDIR`,
 * `ERR_INVALID_ARG_TYPE`, … plus the one legacy code that predates the prefix.
 *
 * They belong with the errnos and not with service verdicts: their messages are
 * written for whoever is reading a stack trace and routinely quote an absolute
 * path ("Cannot find module '/Users/…'"), so a boundary that treats them as
 * authored copy forwards a filesystem path to a caller that must never see one.
 */
const NODE_INTERNAL_CODE_PATTERN = /^ERR_[A-Z0-9_]+$/;
const LEGACY_NODE_MODULE_NOT_FOUND_CODE = "MODULE_NOT_FOUND";

/**
 * Whether an `Error.code` was attached by the platform rather than chosen by
 * ADE. ADE's own codes are lowercase snake_case (`storage_read_failed`), so the
 * two vocabularies cannot collide.
 */
export function isErrnoLikeCode(code: unknown): boolean {
  if (typeof code !== "string") return false;
  const trimmed = code.trim();
  if (!trimmed) return false;
  return ERRNO_CODE_PATTERN.test(trimmed)
    || NODE_INTERNAL_CODE_PATTERN.test(trimmed)
    || trimmed === LEGACY_NODE_MODULE_NOT_FOUND_CODE;
}

export function encodeCodedErrorMessage(code: string, message: string, meta?: { rootPath?: string }): string {
  const base = `${code}: ${message}`;
  return meta?.rootPath ? `${base}${ROOT_PATH_DELIMITER}${meta.rootPath}` : base;
}

const REMOTE_SERVICE_METHOD_WRAPPER = new RegExp(String.raw`^${REMOTE_SERVICE_PATTERN} method \S+ failed(?:\s*\(code -?\d+\))?:\s*`, "i");

export function stripElectronErrorWrapper(message: string): string {
  return message
    .replace(/^Error invoking remote method '[^']+':\s*/i, "")
    // Electron puts the error's class name before its message:
    // "PairedRuntimeTransportUnavailableError: Can't reach …" reached the chat
    // as written. The person needs the sentence, not the class.
    .replace(/^(?:[A-Z][A-Za-z0-9]*)?Error:\s*/i, "")
    // The runtime RPC client wraps every daemon-side failure in "Remote ADE
    // service method <m> failed (code <n>): …". A code the brain attached is
    // behind that wrapper, and without stripping it no brain-side failure can
    // ever be recognised by its code — which is how a project whose data files
    // were unreadable reached the user as a raw libuv errno.
    .replace(REMOTE_SERVICE_METHOD_WRAPPER, "")
    .trim();
}

export function parseCodedErrorMessage(error: unknown): ParsedCodedError {
  const directCode = (error as { code?: unknown } | null)?.code;
  const rawMessage = error instanceof Error ? error.message : String(error ?? "");
  // Split rootPath off FIRST, before the wrapper strip trims the string —
  // otherwise a valid path with trailing whitespace would lose it. rootPath is
  // an opaque filesystem path and is preserved byte-for-byte.
  const delimiterIndex = rawMessage.indexOf(ROOT_PATH_DELIMITER);
  const rootPath = delimiterIndex >= 0 ? rawMessage.slice(delimiterIndex + 1) : "";
  const raw = stripElectronErrorWrapper(delimiterIndex >= 0 ? rawMessage.slice(0, delimiterIndex) : rawMessage);
  const match = raw.match(/^([a-z][a-z0-9_]*)\s*:\s*/i);
  const code = typeof directCode === "string" && directCode.length > 0
    ? directCode
    : match?.[1];
  const message = match ? raw.slice(match[0].length).trim() : raw;
  return {
    ...(code ? { code } : {}),
    message,
    ...(rootPath ? { rootPath } : {}),
  };
}

/**
 * Another computer runs an ADE too old to answer a call this one made. The
 * fix is updating ADE there, so a surface that sees this code offers
 * "Update ADE on <machine>" with an Update button instead of the raw text
 * (`isMachineNeedsUpdateError`).
 */
export const MACHINE_NEEDS_UPDATE_CODE = "machine_needs_update";

/**
 * Refusals whose message is written for the person: their code crosses the
 * wire as a `code: message` prefix (`encodeCodedErrorMessage`) so the sender
 * can act on it, and is not for reading.
 */
const SENTENCE_REFUSAL_CODES: ReadonlySet<string> = new Set([CLOUD_COMPUTER_MOVING_CODE, CLOUD_COMPUTER_SLEEPING_CODE, MACHINE_NEEDS_UPDATE_CODE]);

/**
 * Error text as a person reads it: a refusal written for the person
 * ("computer_moving: This ADE Cloud computer is moving…") reads as its
 * sentence; any other text exactly as it is. The one place that code is taken
 * out of the text (`personErrorText`, `ipcErrorMessage`,
 * `chatLaunchErrorMessage`); the code stays on the error itself.
 */
export function withoutRefusalCode(text: string): string {
  const parsed = parseCodedErrorMessage(text);
  return parsed.code && SENTENCE_REFUSAL_CODES.has(parsed.code) ? parsed.message : text;
}

export function extractCodeFromMessage(error: unknown): string | null {
  return parseCodedErrorMessage(error).code ?? null;
}

/**
 * A `machineNeedsUpdateError`, as thrown in main or after it crossed IPC
 * (Electron keeps only the message, which carries the code).
 */
export function isMachineNeedsUpdateError(error: unknown): boolean {
  return parseCodedErrorMessage(error).code === MACHINE_NEEDS_UPDATE_CODE;
}

/** The error a call to an older computer fails with; `sentence` is the fallback text. */
export function machineNeedsUpdateError(sentence: string): Error & { code: typeof MACHINE_NEEDS_UPDATE_CODE } {
  return codedError(encodeCodedErrorMessage(MACHINE_NEEDS_UPDATE_CODE, sentence), MACHINE_NEEDS_UPDATE_CODE);
}

/**
 * A chat refused because a turn is running (`turn_in_flight`). Older hosts
 * send only the sentence, so its wording is the fallback.
 */
export function isTurnInFlightError(error: unknown): boolean {
  const parsed = parseCodedErrorMessage(error);
  return parsed.code === "turn_in_flight" || /\bturn is running\b/i.test(parsed.message);
}

/** A send refused because a turn is already running; the composer then steers. */
export function isTurnAlreadyActiveError(error: unknown): boolean {
  return /turn is already active|already active/i.test(error instanceof Error ? error.message : String(error));
}

/** A steer refused because the turn ended between the send and the steer; the composer then sends. */
export function isNoActiveTurnToSteerError(error: unknown): boolean {
  return /no active turn to steer/i.test(error instanceof Error ? error.message : String(error));
}

export const ACTION_NOT_CALLABLE_CODE = "action_not_callable";
export const ACTION_NOT_EXPOSED_CODE = "action_not_exposed";

const UNSUPPORTED_ADE_ACTION_MESSAGE = new RegExp(
  String.raw`^Action ['"][^'"]+['"] is (?:not callable|not exposed through ${PRODUCT_NAME_PATTERN} actions)\.?$`,
  "i",
);

/** Mixed-version hosts still send the English sentence; current brains prefix a code. */
export function isUnsupportedAdeActionError(error: unknown): boolean {
  const parsed = parseCodedErrorMessage(error);
  if (parsed.code === ACTION_NOT_CALLABLE_CODE || parsed.code === ACTION_NOT_EXPOSED_CODE) {
    return true;
  }
  return UNSUPPORTED_ADE_ACTION_MESSAGE.test(parsed.message);
}

const UNKNOWN_ADE_ACTION_MESSAGE = new RegExp(String.raw`Unknown ${PRODUCT_NAME_PATTERN} action\b`, "i");
const UNAVAILABLE_ON_CONNECTED_HOST_MESSAGE = new RegExp(String.raw`is unavailable on the connected ${PRODUCT_NAME_PATTERN} host\b`, "i");

/** The brain's JSON-RPC answer for an action it does not have: "Unknown DAEX action: <name>" ("Unknown ADE action" from older brains). */
export function isUnknownAdeActionMessage(text: string): boolean {
  return UNKNOWN_ADE_ACTION_MESSAGE.test(text);
}

/** The web client's answer for a command its host does not offer: "… is unavailable on the connected DAEX host." */
export function isUnavailableOnConnectedHostMessage(text: string): boolean {
  return UNAVAILABLE_ON_CONNECTED_HOST_MESSAGE.test(text);
}
