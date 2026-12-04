/**
 * Failures that are an answer, not a bug, and so never become a Sentry issue:
 * a peer on an older version that does not know an action, an action the
 * caller is not allowed or not able to call, and the outcomes below. One list,
 * so the IPC capture in main, the action endpoint in the brain and every
 * process's `beforeSend` cannot disagree.
 *
 * A handler's own validation error is reported by default; it joins
 * `EXPECTED_OUTCOME_PATTERNS` once Sentry shows it is a state the user can be
 * in rather than a defect. Callers keep these as budgeted Sentry Logs, so a
 * misroute that suddenly answers "not found" everywhere is still searchable.
 */
import {
  ACTION_NOT_CALLABLE_CODE,
  ACTION_NOT_EXPOSED_CODE,
  isUnsupportedAdeActionError,
  parseCodedErrorMessage,
  PROJECT_FOLDER_TOO_SLOW_CODE,
} from "../codedError";
import { CLOUD_COMPUTER_MOVING_CODE, CLOUD_COMPUTER_SLEEPING_CODE } from "../../../../account-directory/src/cloud/errorCodes";
import { PRODUCT_NAME_PATTERN } from "../brandNames";
import { expectedErrorKind } from "../expectedError";
import { REMOTE_SERVICE_PATTERN } from "../runtimeErrors";
import { GITHUB_AUTOLINKS_NOT_ADMIN, GITHUB_AUTOLINKS_REFUSED, GITHUB_AUTOLINKS_SIGN_IN_LACKS_ADMIN } from "../githubAutolinks";
import { PENDING_INPUT_SEND_BLOCKED_MESSAGE } from "../pendingInputSendBlocked";
import { SIMCTL_MISSING } from "../xcodeToolchain";
import { STEER_NO_LONGER_QUEUED_MESSAGE } from "../steerOrder";
import { SECRET_NAME_RULE } from "../types/passwords";
import { LINEAR_NOT_CONNECTED_MESSAGE } from "../types/automations";

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Matched against the error message (or event text). Added from real Sentry traffic, 2026-10-14 and 2026-10-16. */
export const EXPECTED_OUTCOME_PATTERNS: readonly RegExp[] = [
  // A lane or chat that was deleted, archived or moved while a view still held its id.
  /\bLane not found: /,
  /That chat does not exist on this machine/,
  /\bchat session '[^']+' was not found/i,
  // The project's runtime is still starting (or reconnecting) after a launch or switch.
  new RegExp(`unavailable until ${PRODUCT_NAME_PATTERN} is connected to the project runtime`),
  /Local runtime project is not available for this window/,
  // The brain restarting to apply an update, or a project mid-move or mid-switch: the window retries when it is back.
  new RegExp(String.raw`${PRODUCT_NAME_PATTERN} is applying an update\. The background service is restarting`),
  /\bproject_moving: This project is being moved/,
  /Project is switching\. Wait for the current project to finish loading/,
  // A project that is set to follow another ADE machine. Hosting it here is not
  // a thing this computer can do, and the message names the machine to open it
  // on, so a caller (or a retrying brain) is being answered, not broken.
  new RegExp(String.raw`^This project is set to follow another ${PRODUCT_NAME_PATTERN} machine\b`),
  // Mac-only surfaces asked for before the runtime that owns them connected.
  /^(Mac Desktop is not available on this machine|iOS Simulator service is not available)\.$/,
  // A paired machine that is asleep, offline or stopped.
  // "Can't reach X. It may be asleep, or …"; older builds wrote "Can't reach X — it may be asleep or …".
  new RegExp(`Can't reach .+ [Ii]t may be asleep,? or ${PRODUCT_NAME_PATTERN} may be stopped there`),
  new RegExp(`${REMOTE_SERVICE_PATTERN} connection failed recently`),
  new RegExp(`${REMOTE_SERVICE_PATTERN} timed out waiting for method`),
  /Account Activity is reconnecting/,
  /is not sharing this project/,
  // The link to a paired machine dropping or lagging; the pool reconnects on its own.
  new RegExp(String.raw`${REMOTE_SERVICE_PATTERN} connection closed\b`),
  /Runtime RPC channel fell behind the sync connection/,
  /^Sync WebSocket is not open\.$/,
  // streamEvents is a poll with its own 120 s answer; the 150 s IPC timer wins
  // only while that inner timer sits in its late-timer grace (2026-11-23).
  /^IPC handler for 'ade\.remoteRuntime\.(?:callAction|streamEvents)' timed out after/,
  /push relay \w+ failed: (account owner changed|HTTP 5\d\d)/,
  // Git states the user is told about and resolves themselves.
  /\bDIRTY_WORKTREE:/,
  /nothing to commit, working tree clean/,
  /Lane worktree is missing\. Restore or recreate/,
  /GitHub auth missing\./,
  /This credential cannot access /,
  /Unable to detect GitHub repo from git remote/,
  /The base branch ".+" was not found\./,
  /\bfatal: invalid reference: /,
  /\bfatal: not a git repository\b/,
  /\bgit_untrusted_folder:/,
  /Refusing to register the user home directory or filesystem root/,
  /This (chat|CLI session) already started\. Delete its lane|This lane is already set up\. Delete it/,
  // A screenshot or image attachment cleaned up while a chat still shows it.
  /\bPath does not exist: .+\.(png|jpe?g|gif|webp)$/i,
  // Answers to an agent driving a browser or a desktop: it fixes its call and retries.
  /Invalid element selector: /,
  /\b(MAC|WINDOWS)_DESKTOP_(NO_DISPLAY|NO_WINDOW|WINDOW_NOT_FOUND|HANDLE_EXPIRED|CONSENT_REQUIRED|OUT_PATH_OUTSIDE_ROOT|INPUT_LEASE_REQUIRED|PERMISSION_REQUIRED|UNSUPPORTED_PLATFORM):/,
  // Windows host states the user resolves (set up, unlock, free the screen, sign in again).
  /\bWINDOWS_DESKTOP_(SETUP_REQUIRED|HELD|LOCKED|NOT_CONSOLE_SESSION|WRONG_PASSWORD|CANCELLED|ELEVATED_WINDOW|WINDOW_ACTION_FAILED):/,
  /is not on this lane's display/,
  /already has an active writer/,
  /^No matching element was found\.$/,
  /Timed out waiting for the App Control condition after/,
  /\bAPP_CONTROL_RECORDING_NOT_RUNNING:/,
  /^Artifact file not found: /,
  /\bAPP_CONTROL_DEBUG_PORT_CLOSED:/,
  // A PR, review thread or PR creation GitHub refuses; the agent is told why.
  /^PR not found: /,
  /\bdoes not belong to PR \d+/,
  /Failed to create pull request for .+: Validation Failed/,
  // An agent filing the same proof twice; the caller is told which one it matches.
  /\bPROOF_DUPLICATE:/,
  // A provider login that lost access; the user re-signs in.
  /signed in but reports no available models/,
  // GitHub's own outage, not ADE's.
  /GitHub API request failed \(HTTP 5\d\d\)/,
  // Added from Sentry traffic, 2026-10-23.
  // GitHub, Jira and remote-machine sign-ins the user has to fix in Settings.
  /GitHub auth is invalid or missing required access/,
  // Added from Sentry traffic, 2026-10-25: a repository the credential cannot see.
  /^GitHub auth cannot access [^:]+: .+\. Update it in Settings to sync pull requests\.$/,
  /\bAPI rate limit (?:already )?exceeded for user ID\b/,
  /\[jira:unauthenticated\]/,
  GITHUB_AUTOLINKS_REFUSED,
  GITHUB_AUTOLINKS_NOT_ADMIN,
  GITHUB_AUTOLINKS_SIGN_IN_LACKS_ADMIN,
  /^SSH authentication failed for user\(s\) /,
  new RegExp(String.raw`^${PRODUCT_NAME_PATTERN} couldn't connect to this machine\. Check that ${PRODUCT_NAME_PATTERN} is open there`),
  /\bWINDOWS_DESKTOP_SIGN_IN_FAILED: Windows could not verify the password\.|^(?:invalid_argument: )?Enter a Windows user name and password\.$/,
  // A remote machine the user disconnected, or a reconnect mid-call; the pool reconnects on its own.
  /^Remote machine was manually disconnected\. Connect again to use this remote project\.$/,
  new RegExp(String.raw`^${REMOTE_SERVICE_PATTERN} connection was interrupted before ${PRODUCT_NAME_PATTERN} could confirm the action result\.`),
  // ADE quitting while a call was still in flight.
  /^Local runtime connection pool is disposed\.$/,
  // A project whose folder or database moved or vanished; ADE tells the user where.
  /The project database is no longer available at its original location/,
  /\bproject_data_missing: /,
  /\bProject folder not found: /,
  // A Mac with the Command Line Tools but no Xcode.
  SIMCTL_MISSING,
  // The machine itself is out of processes or disk.
  /\bspawn \S+ EAGAIN\b/,
  /\bENOSPC: no space left on device\b/,
  // A project folder this user may not write to (marked where thrown; the
  // text is for a desktop that reads an older brain's reply).
  new RegExp(String.raw`\b${PRODUCT_NAME_PATTERN} can't write to this folder: `),
  // A chat waiting on the user: a recovery choice, a pending question, a turn still running.
  /This chat requires an explicit continuity recovery action before another turn can be sent/,
  new RegExp(`^${escapeRegExp(PENDING_INPUT_SEND_BLOCKED_MESSAGE)}`),
  /^Wait for the current response to finish before /,
  // `turn_in_flight` refusals (marked where thrown now; older brains send only the text).
  /^(?:turn_in_flight: )?(?:Turn is already active\.$|A turn is running\. Stop it first)/,
  /^This chat is still responding\. Wait for the turn to end/,
  new RegExp(String.raw`\bis still owned by another ${PRODUCT_NAME_PATTERN} runtime\. Stop it from that runtime`),
  // Lane rules the user is told about.
  /^Primary lane cannot be (?:deleted|renamed|archived)$/,
  /^Lane delete is already running: /,
  /^Color already in use by lane /,
  // Apple simulator answers: a device another lane owns, one that is off, a path outside the build.
  // (IS_EXTRA is marked where it is thrown now; the code stays for older brains.)
  /\b(?:APPLE_DEVICE_(?:NOT_LANE_OWNED|OFF|EXISTS|IS_EXTRA)|IOS_SIMULATOR_(?:OUT_PATH_OUTSIDE_ROOT|NO_BUILDABLE_TARGET)):/,
  // An agent's Apple call on a lane that has no device yet; the answer says how
  // to make one. Marked where it is thrown now (shared/expectedError.ts); the
  // text stays for older brains, whose errors arrive without the mark.
  /^This lane has no Apple device yet\. /,
  // A lane screen whose display went away (closed, or unplugged) before the
  // stream started: the caller is told; ScreenCaptureKit lists no such display.
  /\bMAC_DESKTOP_DISPLAY_UNAVAILABLE: /,
  // The web client while its computer reconnects or the user switches project.
  /^Reconnecting to this computer\. Try again when connected\.$/,
  /^Project connection changed\.$/,
  // ADE's own fetch boundaries (shared/fetchTransportFailure.ts) name undici's
  // reason in the text, because the cause chain does not cross RPC. The same
  // offline reasons as NETWORK_FAILURE below; a bare reset stays an issue.
  new RegExp(String.raw`^(?:Can't reach GitHub|${PRODUCT_NAME_PATTERN} can't reach its account service) \((?:ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH|UND_ERR_CONNECT_TIMEOUT|TLS handshake cut off)\)`),
  new RegExp(String.raw`^${PRODUCT_NAME_PATTERN}'s account service did not answer in time\.$`),
  // Added from Sentry traffic, 2026-11-02.
  // Answers to a caller (often an agent) that fixes its input and retries.
  new RegExp(`^${escapeRegExp(SECRET_NAME_RULE)}$`),
  /^(?:Path|Attachment source) is not a file\.$/,
  /^This Codex chat does not have a thread to rewind yet\.$/,
  new RegExp(`^${escapeRegExp(STEER_NO_LONGER_QUEUED_MESSAGE)}$`),
  // A Linear call on a machine where Linear is not connected; the UI sends the
  // user to Linear settings.
  new RegExp(`^${escapeRegExp(LINEAR_NOT_CONNECTED_MESSAGE)}$`),
  /^Linear token missing\. /,
  // The network between this machine and GitHub, the account vault or an SSH host.
  /^GitHub API (?:request|response body) timed out\. Check network access on this machine\.$/,
  /^Couldn't read this PR's Actions runs from GitHub: Can't reach GitHub\b/,
  new RegExp(`${PRODUCT_NAME_PATTERN} couldn't reach your ${PRODUCT_NAME_PATTERN} account's vault from this (?:computer|machine)`),
  /^Nothing is accepting SSH connections at \S+\. /,
  // A peer (phone, web) holding a project id from another machine.
  new RegExp(String.raw`^This project is not on this ${PRODUCT_NAME_PATTERN} machine\b`),
  // The ADE Cloud tab refusing an action that needs a lane's computer
  // (`ADE_CLOUD_NEEDS_LANE_SENTENCE`). Preload marks it "user", but the mark
  // does not survive contextBridge, so the window's report reads only the
  // text (ADE-DESKTOP-DD, -DE, -DF; 2026-11-23).
  new RegExp(String.raw`^${PRODUCT_NAME_PATTERN} Cloud runs this on a lane's own computer\. Open a lane, or start one on ${PRODUCT_NAME_PATTERN} Cloud\.$`),
  // A second viewer asking for a lane's live stream while the first start is
  // still running; the answer says to try again once it answers.
  /^capture_starting: Lane \S+'s (?:live stream|recording) is already starting\. Try again once that start answers\.$/,
  // Added from Sentry traffic, 2026-11-07. Marked where thrown now; the text
  // stays for older brains. A Claude Code that is signed out (the chat shows
  // the re-login card), and a move refused until the user publishes or commits.
  new RegExp(String.raw`^Claude Code is detected, but ${PRODUCT_NAME_PATTERN} chat could not authenticate it\. `),
  /^(?:Lane '.+'|Chat '.+'|This chat) can't move yet:\n/,
  // Added from Sentry traffic, 2026-11-09. Cursor refusing a Cloud Agent on a
  // plan that has none ("upgrade to Pro"): the account's state, shown to the user.
  /\[plan_required\]/,
  // Added from Sentry and PostHog traffic, 2026-11-13. Marked where thrown now;
  // the text stays for older brains on paired machines, whose errors arrive
  // without the mark.
  // A lane whose folder was deleted or moved (the current wording of the
  // "Lane worktree is missing" answer above).
  /^Lane '[^']+' worktree is unavailable at '.+'\. Restore or recreate the lane\b/,
  // A Windows sign-in the person did not finish, or whose session dropped.
  /\bWINDOWS_DESKTOP_SIGN_IN_FAILED: Windows sign-in did not complete\./,
  // This computer cannot open an SSH connection to a git host (port 22
  // blocked, no network): the network, not ADE.
  /^ssh: connect to host \S+ port \d+: /,
  // A paired machine that wants this device paired again.
  /says this device's pairing is out of date — pair it again\.$/,
  // A branch already checked out in another worktree: git refuses, and the
  // person picks another branch or closes that worktree.
  /\bfatal: '.+' is already (?:used|checked out) by worktree at /,
  // Refusals the person or agent acts on, from the throw sites marked in this
  // pass: ADE Cloud not on this account, a cloud launch that can't run there,
  // a protected branch.
  new RegExp(String.raw`^${PRODUCT_NAME_PATTERN} Cloud isn't available on this account yet\.$`),
  new RegExp(String.raw`^${PRODUCT_NAME_PATTERN} Cloud sets up GitHub repositories only, and this project has no GitHub origin\.$`),
  /^Refusing to clean up protected branch "/,
  /^A move to .+ may have landed\. Retry it, or open .+ to check, or dismiss it\.$/,
  // Added from Sentry traffic, 2026-11-17. Marked where thrown now; the text
  // stays for older brains. A lane deleted while a view still asks about it,
  // a branch switch with uncommitted files, a pasted pairing code that is not one.
  /^Lane \S+ was not found\.$/,
  /^This lane has uncommitted changes\. Commit or stash them before switching branches\.$/,
  new RegExp(String.raw`^Invalid ${PRODUCT_NAME_PATTERN} pairing link or code\.$`),
  // A project folder that stopped answering (StorageNotAnsweringError), when
  // only its text arrives, as in a provider's turn failure.
  /\bon this computer right now: it is not answering\./,
  // A clone over SSH with no key GitHub accepts: the person sets up a key or uses HTTPS.
  /\bPermission denied \(publickey\)/,
  // Added from PostHog traffic, 2026-11-17. Kimi on a Windows computer with no
  // Git for Windows: the answer tells the person what to install.
  /^Kimi needs Git for Windows: /,
  // Added from Sentry traffic, 2026-11-23. Marked where thrown now; the text
  // stays for older brains. Inputs an agent or a person fixes and retries.
  /^Artifact path is outside allowed import roots: /,
  /^`ade secrets exec` runs only inside this project or one of its lanes\.$/,
  new RegExp(String.raw`^The lane folder is outside ${PRODUCT_NAME_PATTERN}'s managed worktree folder\.$`),
  /^Missing confirmation: /,
  /^sessionId is required\.$/,
];

/**
 * A paired machine on an older build: it lacks a domain, or still wants the
 * projectId older account calls carried. Only an answer from ANOTHER machine
 * is a version gap; the same text from this computer's brain is a bug, so the
 * remote boundaries (remoteConnectionPool, accountConnectionRoutes) mark it
 * expected and this list does not.
 */
const PEER_VERSION_GAP = [
  /(?:^|: )Domain '[^']+' is unavailable in this runtime\./,
  /\bMethod [\w.]+ requires params\.projectId\./,
];

export function isPeerVersionGapMessage(message: string): boolean {
  return PEER_VERSION_GAP.some((pattern) => pattern.test(message));
}

/**
 * The text a genuinely unknown method produces. `runtimeRpcClient` flattens
 * the JSON-RPC error into a plain `Error` with no `.code`, so the text is all
 * there is. `-32601` is deliberately not matched: ADE also throws
 * `methodNotFound` for permission denials.
 */
const UNKNOWN_METHOD_MESSAGE = /method not found:|unsupported remote command:/i;

/**
 * Denial phrasings ADE dresses in a `methodNotFound` code (elevated-role and
 * owner-scope refusals, `adeRpcServer.ts`). A denial is a real problem to
 * show, never a version gap to explain away.
 */
const AUTHORIZATION_DENIAL_MESSAGE = /requires elevated role|requires an authenticated owner scope|not authorized for this caller|not owned by this caller|requires .*(?:permission|scope)|permission denied|not permitted|access denied|unauthorized/i;

/**
 * Another machine refused a call because its ADE does not know it: an unknown
 * method, or an older brain that routes a newer machine-level method as a
 * project method (`isPeerVersionGapMessage`). The fix is updating ADE there.
 * Only for an answer from ANOTHER machine (see `PEER_VERSION_GAP`).
 */
export function isPeerMissingMethodMessage(message: string): boolean {
  if (AUTHORIZATION_DENIAL_MESSAGE.test(message)) return false;
  return UNKNOWN_METHOD_MESSAGE.test(message) || isPeerVersionGapMessage(message);
}

// Each of these names the address or host it failed to reach, so a loopback
// target is visible. A reset or a closed socket mid-request is not on the list:
// its message names no address.
// A TLS handshake cut off names no address either, but only a remote HTTPS
// host has one, so it cannot be a local service.
const NETWORK_FAILURE = /\b(ConnectTimeoutError|Connect Timeout Error|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH|UND_ERR_CONNECT_TIMEOUT)\b|Client network socket disconnected before secure TLS connection was established/;
const LOOPBACK_ADDRESS = /(^|[\s(\[,])(127\.\d+\.\d+\.\d+|::1|localhost)(?=[\s:)\],]|$)/;

/**
 * `fetch failed` because there is no network, or one that blocks ADE's relays.
 * undici names the reason only in the causes. A loopback cause is kept as an
 * issue: that is a local service that stopped answering, not the network.
 */
export function isOfflineFetchFailure(message: string, causes: readonly string[]): boolean {
  if (message !== "fetch failed") return false;
  return causes.some((cause) => NETWORK_FAILURE.test(cause))
    && !causes.some((cause) => LOOPBACK_ADDRESS.test(cause));
}

const MAX_CAUSES = 16;

/**
 * The text of each error under `error` (its `cause` chain and an
 * AggregateError's members), with undici's socket address when it kept one.
 * Bounded, so a huge or cyclic chain cannot slow the report; past the bound the
 * failure is not classed as offline and stays an issue.
 */
function causeTexts(error: Error): string[] | null {
  const texts: string[] = [];
  const seen = new Set<unknown>();
  const pending: unknown[] = [error.cause];
  while (pending.length > 0) {
    const next = pending.shift();
    if (!(next instanceof Error) || seen.has(next)) continue;
    if (seen.size >= MAX_CAUSES) return null;
    seen.add(next);
    const { code, errors, socket } = next as Error & { code?: unknown; errors?: unknown; socket?: { remoteAddress?: unknown } };
    const address = typeof socket?.remoteAddress === "string" ? ` ${socket.remoteAddress}` : "";
    texts.push(`${next.name}: ${next.message}${typeof code === "string" ? ` (${code})` : ""}${address}`);
    pending.push(next.cause);
    if (Array.isArray(errors)) {
      if (errors.length > MAX_CAUSES) return null;
      pending.push(...errors);
    }
  }
  return texts;
}

function failureText(error: unknown): string {
  if (error instanceof Error) return error.message;
  return typeof error === "string" ? error : "";
}

export function isExpectedOutcomeText(text: string): boolean {
  return Boolean(text) && EXPECTED_OUTCOME_PATTERNS.some((pattern) => pattern.test(text));
}

/**
 * Codes `codedError` puts on an error rather than in its message, for the
 * same expected states the text patterns name once the code crosses the wire
 * as a `code: message` prefix.
 */
// `storage_read_failed` is ADE's "unreadable, not corrupt" verdict and
// `storage_io_failed` a drive that stopped answering mid-open: the machine's
// drive (a prompt, a placeholder, a hung disk), not a defect. `db_busy` is
// another ADE process holding the project database through every retry.
const EXPECTED_OUTCOME_CODES: ReadonlySet<string> = new Set([
  "project_data_missing",
  "project_moving",
  "db_path_changed",
  "git_untrusted_folder",
  "storage_read_failed",
  "storage_io_failed",
  "db_busy",
  // A project whose folder is too slow to open; the brain reports the refusal once.
  PROJECT_FOLDER_TOO_SLOW_CODE,
  // A chat refusing a send or restart while its turn runs; the caller waits or stops it.
  "turn_in_flight",
  // An ADE Cloud computer a move holds refusing a chat send; the sender queues it on the account.
  CLOUD_COMPUTER_MOVING_CODE,
  // An ADE Cloud computer about to sleep refusing new work; the sender queues it or wakes the computer.
  CLOUD_COMPUTER_SLEEPING_CODE,
  // A clone or create into a folder that already exists; the renderer offers
  // to open it or pick another folder (projectCopies.ts).
  "target_exists",
  // Another ADE brain on this computer runs the chat; the message names it.
  "chat_runtime_owned_elsewhere",
  // A machine with no ADE account signed in (lane sharing, account reads).
  "signed_out",
  // A GitHub read with no GitHub sign-in on this machine (no `gh` login, no
  // PAT); the repository picker tells the user to sign in.
  "github_not_connected",
  // A launch the disk-pressure gate refused (`diskPressure.ts`): the drive is
  // full, and the person frees space.
  "disk_full",
  // Lane sharing asked of a machine with no brain, or a brain without sync;
  // the Lanes screen shows the reason (`laneShareModel.ts`).
  "lane_share_no_runtime",
]);

/**
 * An answer the caller gets, worth a Sentry Log but not an issue. The throw
 * site's own mark (`shared/expectedError.ts`) decides first; the text patterns
 * above are for errors thrown before that mark existed, or by code that
 * cannot carry one.
 */
export function isExpectedOutcome(error: unknown): boolean {
  if (expectedErrorKind(error)) return true;
  const text = failureText(error);
  if (isExpectedOutcomeText(text)) return true;
  const code = parseCodedErrorMessage(error).code;
  if (code && EXPECTED_OUTCOME_CODES.has(code)) return true;
  return isOfflineFetchError(error);
}

/**
 * A `fetch failed` whose cause chain says the network is down or blocks the
 * host. The chain does not survive RPC, so a boundary that forwards the error
 * marks it on the wire; the far side cannot tell it from a defect otherwise.
 */
export function isOfflineFetchError(error: unknown): boolean {
  if (!(error instanceof Error) || error.message !== "fetch failed") return false;
  const causes = causeTexts(error);
  return causes !== null && isOfflineFetchFailure(error.message, causes);
}

const PROGRAMMING_ERROR_NAMES = new Set(["TypeError", "ReferenceError", "RangeError", "SyntaxError", "EvalError"]);
const STORAGE_FAILURE = /\bSQLite\b|\bSQLITE_|\bdatabase is (?:not open|locked)\b|\bdatabase disk image is malformed\b/i;

/** System-call failures that mean the machine is in trouble, not that a path was wrong. */
const RESOURCE_ERRNOS = new Set(["EMFILE", "ENFILE", "ENOMEM", "EIO"]);

/**
 * A failure that is a defect in ADE whoever made the call: a JavaScript
 * runtime error, the project database failing, or the machine running out of
 * files, memory or I/O. An agent's own mistakes (a tab that closed, a file
 * that does not exist, a note too long) are answers to the agent; these are
 * not.
 */
export function isProgrammingError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const code = (error as { code?: unknown }).code;
  return PROGRAMMING_ERROR_NAMES.has(error.name)
    || STORAGE_FAILURE.test(error.message)
    || (typeof code === "string" && RESOURCE_ERRNOS.has(code));
}

export function isExpectedFailure(error: unknown): boolean {
  if (isUnsupportedAdeActionError(error)) return true;
  const code = parseCodedErrorMessage(error).code;
  return code === ACTION_NOT_CALLABLE_CODE || code === ACTION_NOT_EXPOSED_CODE;
}
