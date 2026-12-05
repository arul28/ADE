import { mintDeviceApprovalLink } from "../deviceAppApproval";
import { expectCloudComputerSignIn } from "../newDeviceEmail";
import { unsettledPhoneMilli } from "./credits";
import { cachedHmacSha256Key } from "./seal";
import { findByUserCode, normalizeUserCode, resolveDeviceRequestOptions } from "../deviceAuthorization";
import { sha256Hex } from "../sinkUtils";
import { ADE_FREE_MODELS, isAdeFreeModelId } from "../../../desktop/src/shared/adeFreeModels";
import { isFreeModelId } from "../../../desktop/src/shared/freeModels";
import { FREE_MODEL_FALLBACK_DEFAULT_ID, getModelById } from "../../../desktop/src/shared/modelRegistry";
import { noteFreeModelLaunch } from "./freeModels";
import { captureCloudSignInStep, type CloudSignInStep, type CloudWaitUntil } from "./analytics";
import { chargeSignInWait, openSignInFreeWait, signInChargeOf, signInChargedEndNoteOf, signInClientOf, signInEndNoteOf } from "./signInWait";
import { trustedHttpsOrigin } from "../trustedOrigin";
import {
  CLOUD_AUTO_SIZE,
  CLOUD_AUTO_SIZE_MEMORY_MS,
  CLOUD_INSTANCE_HEADER,
  CLOUD_LANE_METADATA,
  CLOUD_LAUNCH_ENV,
  CLOUD_LAUNCH_ZEN_QUERY,
  CLOUD_LAUNCH_JOIN_TTL_MS,
  CLOUD_LAUNCH_MAX_ARGS_BYTES,
  CLOUD_LAUNCH_MAX_FILE_BYTES,
  CLOUD_LAUNCH_MAX_FILES,
  CLOUD_LAUNCH_MAX_PROMPT_CHARS,
  CLOUD_LAUNCH_MAX_STAGES,
  CLOUD_LAUNCH_METADATA,
  CLOUD_LAUNCH_RECORD_TTL_MS,
  CLOUD_LAUNCH_COMPUTER_STOPPED,
  CLOUD_MAC_START_FAILED_SENTENCES,
  CLOUD_LAUNCH_OUT_OF_CREDITS,
  CLOUD_LAUNCH_OUT_OF_CREDITS_WAY_OUT,
  CLOUD_LAUNCH_COMPUTER_KEPT,
  CLOUD_LAUNCH_CANCELLED_COMPUTER_KEPT,
  CLOUD_COMPUTER_DELETE_OWED_CODE,
  CLOUD_LAUNCH_DELETE_OWED,
  CLOUD_LAUNCH_SIGN_IN_TIMED_OUT,
  CLOUD_LAUNCH_SIGN_IN_TIMED_OUT_KEPT,
  LEGACY_CLOUD_LAUNCH_SIGN_IN_TIMED_OUT,
  CLOUD_SIGN_IN_END_GRACE_MS,
  CLOUD_PATHS,
  type CloudAutoSizeRefusal,
  type CloudFreeModelsState,
  type CloudLaunchAttachment,
  type CloudLaunchAutoSize,
  type CloudLaunchList,
  type CloudLaunchRecord,
  type CloudLaunchSignIn,
  type CloudLaunchSummary,
  type CloudLaunchStage,
  type CloudLaunchSizeChoice,
  type CloudLaunchStageStatus,
  type CloudLaunchState,
  type CloudMachineLaunchFacts,
  type CloudBotLaunchFacts,
  CLOUD_BOT_HAS_COMPUTER_CODE,
  CLOUD_BOT_HOME_ENV,
  CLOUD_BOT_LAUNCH_MIN_VERSION_SETTING,
  CLOUD_BOT_LAUNCH_UNAVAILABLE_CODE,
  type CloudServerLaunchRequest,
  type CloudTierId,
  type CloudUpdateChannel,
  CLOUD_REMOTE_SIGN_IN_KINDS,
  cloudLaneColorOf,
  cloudRemoteSignInOf,
} from "./contract";
import { ROW_ID, UNREADABLE_REQUEST_MESSAGE, UUID_PATTERN, badRequest, clippedText, fail, json, readJson, shortString } from "./http";
import { projectKeysOf } from "./repositoryAddresses";
import { WAKE_PORT, cloudSizeFor, cloudSizeForTier, isMeteredStatus, type CloudSize } from "./plans";
import { CloudProviderError, TRY_AGAIN_CODE, type CloudProvider } from "./provider";
import { requestNetwork } from "./sponsoredConsent";
import { noteComputerJoin, smallUsesNoHours } from "./sponsoredSmall";
import { freeSmallWayOut, releaseFirstProof } from "./adPrice";
import type { GravityEnv } from "./gravity";
import { ACCOUNT_BLOCKED_MESSAGE } from "./blocks";
import { freePlanGithubOf } from "./freePlanGithub";
import { FILE_ID, handleGetFile, handlePutFile, r2KeyOf, r2PrefixOf } from "./launchFiles";
import { LAUNCH_AGENT_STAGE, launchComputerInUse } from "./launchComputerUse";
import {
  boughtPlanIdOf,
  LAUNCH_COMPUTER_DELETED,
  LEGACY_LAUNCH_COMPUTER_DELETED,
  PENDING_TIMEOUT_MS,
  deleteComputer,
  deleteOwedMeterStatements,
  freeWakeStatements,
  hasNoFreePlan,
  isOutOfHoursFor,
  listComputers,
  liveUsedMilli,
  loadAccount,
  logCloud,
  ownedComputer,
  parseJsonColumn,
  readSetting,
  reportCloudFailure,
  statusChangeStatements,
  statusGuard,
  type CloudEnv,
  type ComputerRow,
} from "./store";
import { createAnswerOf, type CreateComputerExtras, type CreateComputerOutcome } from "./createOutcome";
import { launchChannel, readUpdateChannel, readUpdateTargets } from "./updates";
import { MAC_DELETE_FAILED_CODE, MAC_SIZE, isMacRow, macStateForClient, macStoppedForDelete, macsStoppedByPerson, markMacDeleteAfterSave } from "./macProvider";
import { afterComputerDeleted, afterDeleteOptionsFor, type AfterDeleteOptions } from "./computerDeleteAfter";
import { macReaches } from "./macSwitch";
import { markKeepLaneStatement, unmarkKeepLaneStatement } from "./lanesWithoutComputer";
import type { ServerGitCheck } from "./accountVault";
// A cycle (chatMessages imports this file); only called at request time.
import { carryLaunchMessagesToChat } from "./chatMessages";
import { liveBotComputer } from "./botComputers";
import { BRAND } from "../../../desktop/src/shared/brand";
import { accountRepoScopeKey } from "../../../desktop/src/shared/accountSettingsScope";
import { isBotId } from "../../../desktop/src/shared/types/bots";
import {
  LAUNCH_MESSAGE_ID,
  accountLaunchMessagesStatement,
  dropFirstMessageStatement,
  expiredLaunchMessagesStatement,
  failQueuedMessagesStatement,
  firstMessageDeliveredStatement,
  chatMessagesDeliveredStatement,
  firstMessageStatement,
  refusedStartMessagesStatement,
  routeLaunchMessages,
} from "./launchMessages";

/**
 * The server launcher (docs/features/ade-cloud/README.md, "A new lane with no
 * computer of your own"; this package's README, "Launches from the web and
 * the phone"): every lane on a new computer of its own. An ADE app or CLI sends it and then
 * follows the computer's own launch (`cloudLaneLaunchService.ts`); a caller
 * with no computer (the web, the phone, an automation on ADE Cloud) reads
 * the record here.
 *
 * The new computer drives its own launch. The server never runs a long step:
 * it makes the computer (the one create path, `createComputer`), keeps the
 * launch's facts, checks a one-time join code, mints the sign-in link and
 * records progress.
 *
 * The join code is the only secret and the only proof: in the computer's env
 * only, 30 minutes, and minting a link only for the launch's account. The
 * `x-ade-instance` header and the provider's metadata name the launch's
 * computer; they prove nothing about who calls. The code is
 * HMAC(`CLOUD_LAUNCH_JOIN_KEY`, launch id and a random salt), so a start
 * retried after a lost create answer puts the same code in the same
 * computer's env; the server keeps the salt and the code's SHA-256, never
 * the code. The first join spends it. While the launch is still joining and
 * the sign-in it named was not approved, the code may join again (a brain
 * that restarted mid-sign-in, or a join whose answer was lost), at most
 * `MAX_REJOINS` times: each join names a fresh device sign-in.
 */

/**
 * `retrying`: a Retry holds the launch while it deletes the failed computer
 * (`restartFailedLaunch`). Never shown: the record reads `making` with no
 * computer. Starts answer it as it is, and the old computer's reports and
 * joins are refused.
 */
type LaunchRowState = CloudLaunchState | "retrying";

export type LaunchRow = {
  launch_id: string;
  user_id: string;
  state: LaunchRowState;
  kind: string | null;
  size_id: string | null;
  /** `CloudLaunchAutoSize["why"]` once the computer is bigger than the size asked for (migration 0036). */
  auto_size: string | null;
  project_origin: string | null;
  lane_id: string | null;
  lane_name: string | null;
  request_json: string | null;
  instance_id: string | null;
  join_salt: string | null;
  join_hash: string | null;
  join_expires_at: number | null;
  join_used_at: number | null;
  join_rejoins: number;
  join_user_code: string | null;
  approval_url: string | null;
  stages_json: string | null;
  error: string | null;
  /** Migration 0039: the saved chat this launch continues (`continueChat`). */
  continue_machine_key?: string | null;
  continue_chat_id?: string | null;
  session_id: string | null;
  /** While `waiting_for_sign_in`: CloudLaunchSignIn as JSON (migration 0038). */
  sign_in_json: string | null;
  /** Migration 0076 (`signInWait.ts`): the sign-in wait's free window, when it opened, and when it was charged after all. */
  sign_in_free_at?: number | null;
  sign_in_free_opened_at?: number | null;
  sign_in_charged_at?: number | null;
  sign_in_used_at?: number | null;
  /** Migration 0083: someone used its computer before its chat started (`launchComputerInUse`). */
  computer_used_at?: number | null;
  /** Migration 0096: the bot a `bot` launch is for (one live launch per bot). */
  bot_id?: string | null;
  created_at: number;
  updated_at: number;
  expires_at: number;
};

export type LaunchRouteDeps = {
  provider: CloudProvider | null;
  now: number;
  createComputer: (userId: string, provider: CloudProvider, extras: CreateComputerExtras) => Promise<CreateComputerOutcome>;
  /**
   * C4 on the server: refuses a start for a repository a new computer couldn't
   * clone (`serverGitCheck`). Left out, nothing is checked (an automation's run
   * checked what it could when its rule was registered).
   */
  gitCheck?: (origin: string) => Promise<ServerGitCheck>;
  /**
   * The owner's kill switch and the account's hourly launch limit, asked only
   * for a launch that makes a new computer (never a replay of one). Left out
   * (an automation's run), only the create's own checks run.
   */
  refuseNewLaunch?: () => Promise<Response | null>;
  /**
   * The plan's computer limit, asked before a Retry that keeps its used
   * computer and makes a new one beside it. Left out: the create's own check refuses.
   */
  computerLimitRefusal?: () => Promise<Response | null>;
  /** Told after the computer wrote progress or the launch was cancelled (an automation's run follows its launch). */
  onProgress?: (record: CloudLaunchRecord) => Promise<void>;
  /**
   * What a waiting launch's step shows that only the account knows (DAEX Free
   * Models reach it; it has a computer of its own), read once per request when
   * a launch waits. Left out: neither shows.
   */
  signInExtras?: () => Promise<SignInExtras>;
  /** Whether DAEX Free Models can run this account's chat now, for `POST .../free-model`. Left out: refused. */
  freeModelGate?: () => Promise<FreeModelGate>;
  /**
   * The caller knows OpenCode Zen's free model at the sign-in step
   * (`CLOUD_LAUNCH_ZEN_QUERY`, set by `routeLaunches`). Left out (an app
   * released before it, any other caller): the step offers a DAEX Free Model
   * or nothing, and the move never goes to Zen.
   */
  zenFreeModel?: boolean;
  /** The request's own `waitUntil`, for the step's events. */
  waitUntil?: CloudWaitUntil;
};

const UUID = UUID_PATTERN;
/** `AgentChatPermissionMode` (the desktop's chat types): the modes a chat on the computer accepts. */
const CHAT_PERMISSION_MODES: ReadonlySet<string> = new Set(["default", "auto", "plan", "edit", "full-auto", "config-toml"]);
/**
 * An ADE model registry id, as the desktop sends it: OpenCode and Pi ids carry
 * the provider's own model name `encodeURIComponent`-escaped
 * (`opencode/openrouter/anthropic%2Fclaude-…`), so that alphabet too.
 */
const MODEL_ID = /^[A-Za-z0-9_.:/%!~*'()-]{1,300}$/;
const STAGE_ID = /^[a-z][a-z0-9_-]{0,39}$/;
const STAGE_STATUSES: ReadonlySet<CloudLaunchStageStatus> = new Set(["pending", "running", "done", "failed", "skipped", "warning"]);
/** Branch names: what git allows that is safe to carry, at a sane length. */
const BRANCH = /^[A-Za-z0-9._/@+-]{1,250}$/;
const utf8 = new TextEncoder();
/** A value's JSON size in bytes (UTF-8), the unit of `CLOUD_LAUNCH_MAX_ARGS_BYTES`; a string's length counts UTF-16 units. */
const jsonBytes = (value: unknown): number => utf8.encode(JSON.stringify(value)).byteLength;

const NOT_FOUND = "DAEX Cloud has no such launch.";
const notFound = () => fail("not_found", NOT_FOUND, 404);
const JOIN_REFUSED = "This computer can't join with that code.";
/** What a launch that never signed its computer in shows once its join window closed. */
const JOIN_NEVER_FINISHED = "The new computer couldn't sign in.";
/** What a Mac launch shows when DAEX failed to start on its Mac at every try (`bootFailed` in macProvider.ts). */
const MAC_BOOT_NEVER_FINISHED = "DAEX didn't start on this Mac. Retry to start the lane on a new Mac.";

/**
 * A Mac whose DAEX failed to start at every try was stopped: its launch, still waiting for the join, fails now with
 * what to do, rather than at the end of its join window. The cron deletes its computer (the failed launches below),
 * so Retry makes a new one and the plan's computer slot is free meanwhile.
 */
export async function failMacLaunchAtBootCap(env: CloudEnv, instanceId: string, now: number): Promise<void> {
  const failed = await env.DB.prepare(`
    update cloud_launches set state = 'failed', error = ?, approval_url = null, updated_at = ?
    where instance_id = ? and state in ('making', 'joining', 'needs_approval')
  `).bind(MAC_BOOT_NEVER_FINISHED, now, instanceId).run();
  if ((failed.meta?.changes ?? 0) > 0) logCloud("cloud.launch_mac_boot_failed", { instanceId });
}
/** How often a spent join code may join again: a brain whose earlier sign-in didn't finish, never a link mint without end. */
const MAX_REJOINS = 5;
/** What a person's start shows when nothing was made for it (`failUnjoinedLaunches`); Retry starts it again under the same id. */
const LAUNCH_MADE_NOTHING = "DAEX Cloud couldn't make this lane's computer. Try again.";
/** The computer joined before its launch's create finished: it asks again in a moment. */
const joinNotReady = () => fail("join_not_ready", "The computer is still being set up.", 409);
/** The stages before which a cancel still deletes the computer: nothing of the agent ran yet. */
const AGENT_STAGE = LAUNCH_AGENT_STAGE;

/** `/cloud/launches/<id>/<action>/<rest...>`, or null for any other path. */
export function launchRouteOf(path: string): { launchId: string; action: string | undefined; rest: string[] } | null {
  if (!path.startsWith(`${CLOUD_PATHS.launches}/`)) return null;
  const [launchId = "", action, ...rest] = path.slice(CLOUD_PATHS.launches.length + 1).split("/");
  return { launchId: launchId.toLowerCase(), action, rest };
}

/** The join is the one launch route with no account token: the computer has none yet. */
export function isLaunchJoinRequest(path: string, method: string): boolean {
  const route = launchRouteOf(path);
  return method === "POST" && route?.action === "join" && route.rest.length === 0;
}

/** Compares two hex digests without stopping at the first difference. */
function sameDigest(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let index = 0; index < a.length; index += 1) diff |= a.charCodeAt(index) ^ b.charCodeAt(index);
  return diff === 0;
}

const base64Url = (bytes: Uint8Array): string =>
  btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/** 16 random bytes: the launch's join salt, kept in its row from the first start. */
const newJoinSalt = (): string => base64Url(crypto.getRandomValues(new Uint8Array(16)));

/**
 * The computer's join code: HMAC-SHA256(`CLOUD_LAUNCH_JOIN_KEY`, launch id and
 * salt), base64url. A retried start works it out again from the kept salt, so
 * the computer an earlier attempt made (adopted by the create's replay) holds
 * the code the row's hash matches. Null when the key isn't set.
 */
const joinKeyEncoder = new TextEncoder();

async function joinCodeOf(env: CloudEnv, launchId: string, salt: string): Promise<string | null> {
  const secret = env.CLOUD_LAUNCH_JOIN_KEY?.trim();
  if (!secret) return null;
  const key = await cachedHmacSha256Key(secret);
  return base64Url(new Uint8Array(await crypto.subtle.sign("HMAC", key, joinKeyEncoder.encode(`ade-cloud-launch-join:v1:${launchId}:${salt}`))));
}

/** `github.com/owner/repo` from any spelling a git remote has, or null for anything that isn't GitHub. */
export function githubOriginOf(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const text = raw.trim().replace(/[?#].*$/, "").replace(/\/+$/, "").replace(/\.git$/i, "");
  const match = /^(?:(?:https?|ssh|git):\/\/(?:[^@/]+@)?|git@)?github\.com[:/]([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/i.exec(text);
  if (!match) return null;
  return `github.com/${match[1]!.toLowerCase()}/${match[2]!.toLowerCase()}`;
}

/** A new lane's name from the first message: its first line, a few words. The computer renames it (`autoName`). */
function laneNameFromPrompt(chat: unknown): string {
  const prompt = chat && typeof chat === "object" ? (chat as Record<string, unknown>).prompt : null;
  const line = typeof prompt === "string" ? prompt.replace(/[\u0000-\u001f]/g, " ").trim().split(/\s+/).slice(0, 8).join(" ") : "";
  return (line.length > 60 ? `${line.slice(0, 59).trimEnd()}…` : line) || "New lane";
}

export function parseAttachments(value: unknown): CloudLaunchAttachment[] | string {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > CLOUD_LAUNCH_MAX_FILES) return `A launch takes at most ${CLOUD_LAUNCH_MAX_FILES} files.`;
  const out: CloudLaunchAttachment[] = [];
  for (const entry of value) {
    const record = entry && typeof entry === "object" ? entry as Record<string, unknown> : null;
    const fileId = typeof record?.fileId === "string" && FILE_ID.test(record.fileId) ? record.fileId : null;
    const name = shortString(record?.name, 200);
    const contentType = shortString(record?.contentType, 120) ?? "application/octet-stream";
    const sizeBytes = typeof record?.sizeBytes === "number" && Number.isInteger(record.sizeBytes) ? record.sizeBytes : -1;
    if (!fileId || !name || sizeBytes < 0 || sizeBytes > CLOUD_LAUNCH_MAX_FILE_BYTES) return "A file on this launch can't be read.";
    if (out.some((file) => file.fileId === fileId)) return "A file is named twice on this launch.";
    out.push({ fileId, name, contentType, sizeBytes });
  }
  return out;
}

/** A parsed start: a chat always names its first message (the launch id when the client left it out). */
export type ParsedLaunchRequest = CloudServerLaunchRequest & { chat?: NonNullable<CloudServerLaunchRequest["chat"]> & { messageId: string } };

/** The start's body as a launch request, or the sentence that says what's wrong. */
export function parseLaunchRequest(body: Record<string, unknown>): ParsedLaunchRequest | string {
  const launchId = typeof body.launchId === "string" ? body.launchId.trim().toLowerCase() : "";
  if (!UUID.test(launchId)) return "A launch needs a launch id (a UUID).";
  const kind = body.kind === "chat" || body.kind === "lane" ? body.kind : null;
  if (!kind) return "A launch is a chat or a lane.";
  // Left out (the web, the phone): Small, ADE's default, which may move up once (`CLOUD_AUTO_SIZE`).
  const sizeOmitted = body.sizeId === undefined || body.sizeId === null;
  const sizeId = sizeOmitted ? CLOUD_AUTO_SIZE.from : body.sizeId;
  if (!cloudSizeForTier(sizeId)) return "That size isn't one DAEX Cloud offers.";
  // Linux (left out) or a Mac; anything else is refused as a size DAEX doesn't offer (the switch's own check is in `handleStart`).
  if (body.os != null && body.os !== "linux" && body.os !== "mac") return "That size isn't one DAEX Cloud offers.";
  const os = body.os === "mac" ? "mac" as const : undefined;
  const project = body.project && typeof body.project === "object" ? body.project as Record<string, unknown> : null;
  const origin = githubOriginOf(project?.origin);
  if (!origin) return "Only GitHub repositories can start a lane on DAEX Cloud.";
  const lane = body.lane && typeof body.lane === "object" ? body.lane as Record<string, unknown> : null;
  // The computer's launch reserves this id for its lane, which must be a UUID (`chatLaunchService.start`).
  // Left out (a new lane from the web or the phone): the launch id, so a retried start names the same lane.
  const laneId = lane?.id == null ? launchId
    : typeof lane.id === "string" && UUID.test(lane.id.trim().toLowerCase()) ? lane.id.trim().toLowerCase() : null;
  // Left out: a name from the first message, which the computer renames with the AI name.
  const laneNameOmitted = lane?.name == null;
  const laneName = laneNameOmitted ? laneNameFromPrompt(body.chat) : shortString(lane?.name, 200);
  if (!laneId || !laneName) return "A launch needs its lane's id (a UUID) and name.";
  const from = lane?.from == null ? null : typeof lane.from === "string" && BRANCH.test(lane.from.trim()) ? lane.from.trim() : undefined;
  const existingBranch = lane?.existingBranch == null ? null
    : typeof lane.existingBranch === "string" && BRANCH.test(lane.existingBranch.trim()) ? lane.existingBranch.trim() : undefined;
  if (from === undefined || existingBranch === undefined) return "That branch name can't be used.";
  if (from && existingBranch) return "A lane starts from a branch or works on one, not both.";
  // The app's pick for the lane's color; not a `#rrggbb` hex is left out (the computer picks one), never refused.
  const laneColor = cloudLaneColorOf(lane?.color);
  let chat: ParsedLaunchRequest["chat"];
  if (kind === "chat") {
    const raw = body.chat && typeof body.chat === "object" ? body.chat as Record<string, unknown> : null;
    const provider = typeof raw?.provider === "string" && /^[a-z][a-z0-9_-]{0,39}$/.test(raw.provider) ? raw.provider : null;
    const modelId = typeof raw?.modelId === "string" && MODEL_ID.test(raw.modelId) ? raw.modelId : null;
    const permissions = typeof raw?.permissions === "string" && CHAT_PERMISSION_MODES.has(raw.permissions) ? raw.permissions : null;
    const effort = raw?.effort == null ? null : typeof raw.effort === "string" && /^[a-z][a-z0-9_-]{0,39}$/.test(raw.effort) ? raw.effort : undefined;
    const prompt = typeof raw?.prompt === "string" ? raw.prompt : null;
    const messageId = raw?.messageId == null ? launchId : typeof raw.messageId === "string" && LAUNCH_MESSAGE_ID.test(raw.messageId) ? raw.messageId : null;
    if (!messageId) return "The first message's id can't be used.";
    if (!provider || !modelId || !permissions || effort === undefined || prompt == null) return "A chat launch needs its provider, model, permissions and first message.";
    if (prompt.length > CLOUD_LAUNCH_MAX_PROMPT_CHARS) return "The first message is too long.";
    const attachments = parseAttachments(raw?.attachments);
    if (typeof attachments === "string") return attachments;
    if (!prompt.trim() && attachments.length === 0) return "The first message is empty.";
    chat = {
      provider,
      modelId,
      ...(effort ? { effort } : {}),
      permissions,
      ...(raw?.fast === true ? { fast: true } : {}),
      prompt,
      ...(attachments.length ? { attachments } : {}),
      messageId,
    };
  }
  const madeByRaw = body.madeBy && typeof body.madeBy === "object" ? body.madeBy as Record<string, unknown> : null;
  const agent = madeByRaw?.agent === "chat" || madeByRaw?.agent === "automation" || madeByRaw?.agent === "mcp" ? madeByRaw.agent : null;
  const madeBy: CloudServerLaunchRequest["madeBy"] = madeByRaw?.kind === "automation"
    ? { kind: "automation", ruleId: shortString(madeByRaw.ruleId, 120) }
    : madeByRaw?.kind === "agent" && agent
      ? { kind: "agent", agent, chatSessionId: shortString(madeByRaw.chatSessionId, 200) }
      : { kind: "person" };
  // What the app asked for; left out (the web and the phone send none) is
  // decided when the computer is made, from the stable image (`launchChannel`).
  const channel = readUpdateChannel(body.channel);
  const sizeChoice: CloudLaunchSizeChoice | null = body.sizeChoice === "default" || body.sizeChoice === "capped" || body.sizeChoice === "picked"
    ? body.sizeChoice
    : sizeOmitted ? "default" : null;
  // Continue a saved chat on the new computer: needs the chat's own lane, named by the caller.
  let continueChat: CloudServerLaunchRequest["continueChat"];
  if (body.continueChat != null) {
    const raw = typeof body.continueChat === "object" && !Array.isArray(body.continueChat) ? body.continueChat as Record<string, unknown> : null;
    const machineKey = typeof raw?.machineKey === "string" && ROW_ID.test(raw.machineKey.trim()) ? raw.machineKey.trim() : null;
    const chatId = typeof raw?.chatId === "string" && ROW_ID.test(raw.chatId.trim()) ? raw.chatId.trim() : null;
    if (!machineKey || !chatId) return "The chat to continue can't be read.";
    if (raw?.kind != null && raw.kind !== "chat" && raw.kind !== "cli") return "The chat to continue can't be read.";
    if (kind !== "chat") return "Only a chat launch continues a chat.";
    if (lane?.id == null) return "A launch that continues a chat names the chat's lane.";
    continueChat = { machineKey, chatId, ...(raw?.kind === "cli" ? { kind: "cli" as const } : {}) };
  }
  // An ADE app's own launch args, kept as sent: the computer parses them as every entry's.
  let launch: Record<string, unknown> | null = null;
  if (body.launch != null) {
    if (typeof body.launch !== "object" || Array.isArray(body.launch)) return "The launch's settings can't be read.";
    if (jsonBytes(body.launch) > CLOUD_LAUNCH_MAX_ARGS_BYTES) return "The launch's settings are too big.";
    launch = body.launch as Record<string, unknown>;
  }
  return {
    launchId,
    kind,
    ...(os ? { os } : {}),
    sizeId: sizeId as CloudTierId,
    // A Mac has one size: nothing may move it.
    ...(os ? { sizeChoice: "picked" as const } : sizeChoice ? { sizeChoice } : {}),
    project: { origin },
    lane: {
      id: laneId,
      name: laneName,
      ...(from ? { from } : {}),
      ...(existingBranch ? { existingBranch } : {}),
      // A lane on a branch keeps the branch's name.
      ...((lane?.autoName === true || laneNameOmitted) && !existingBranch ? { autoName: true } : {}),
      ...(laneColor ? { color: laneColor } : {}),
    },
    ...(chat ? { chat } : {}),
    madeBy,
    ...(channel ? { channel } : {}),
    ...(launch ? { launch } : {}),
    ...(continueChat ? { continueChat } : {}),
  };
}

/**
 * A launch still `joining` or `needs_approval` once its join window closed
 * never signed its computer in (a computer with no token can't say so
 * itself), so it reads as failed. The row keeps its state: a computer that
 * did sign in at the last moment still reports `joined`.
 */
const joinNeverFinished = (row: LaunchRow, now: number): boolean =>
  (row.state === "joining" || row.state === "needs_approval") && row.join_expires_at != null && row.join_expires_at <= now;

/** A Retry still `retrying` this long stopped mid-delete (its Worker ended): the next Retry takes it over. */
const RETRY_HOLD_MS = 5 * 60_000;
const RETRY_STOPPED = "The retry stopped before its new computer was made. Retry again.";
const retryHoldStopped = (row: LaunchRow, now: number): boolean => now - row.updated_at >= RETRY_HOLD_MS;

/**
 * A failed launch whose computer the server kept for its use: the error says
 * the computer and its work are still there. A launch whose computer was
 * deleted with it unfinished has none in use (`recordOf`). The stored error
 * stays as it was, for the sweeps that match it.
 */
function keptComputerError(error: string | null, kind: string | null): string | null {
  if (isSignInNeverFinished(error)) return CLOUD_LAUNCH_SIGN_IN_TIMED_OUT_KEPT;
  return `${error?.trim() || (kind === "lane" ? "The lane didn't start." : "The chat didn't start.")} ${CLOUD_LAUNCH_COMPUTER_KEPT}`;
}

export function recordOf(row: LaunchRow, now: number): CloudLaunchRecord {
  const neverJoined = joinNeverFinished(row, now);
  const retrying = row.state === "retrying";
  // A hold whose Worker stopped mid-delete reads as failed, so the caller's
  // Retry (a POST with `retry`) takes it over (`restartFailedLaunch`).
  const retryStopped = retrying && retryHoldStopped(row, now);
  const ended = neverJoined || retryStopped || row.state === "failed" || row.state === "cancelled";
  const stages = parseJsonColumn<CloudLaunchStage[]>(row.stages_json, [], { launchId: row.launch_id, column: "stages_json" });
  // A launch whose computer was deleted (`LAUNCH_COMPUTER_DELETED`) has none in use, whoever used it before.
  const computerDeleted = row.error === LAUNCH_COMPUTER_DELETED || row.error === LEGACY_LAUNCH_COMPUTER_DELETED;
  const computerInUse = !retrying && row.state !== "cancelled" && !computerDeleted && row.instance_id != null && (row.computer_used_at != null || row.sign_in_used_at != null);
  const error = neverJoined ? JOIN_NEVER_FINISHED : retryStopped ? RETRY_STOPPED : row.error;
  return {
    launchId: row.launch_id,
    state: neverJoined || retryStopped ? "failed" : retrying ? "making" : row.state as CloudLaunchState,
    kind: row.kind === "chat" || row.kind === "lane" || row.kind === "machine" || row.kind === "bot" ? row.kind : null,
    sizeId: (row.size_id as CloudTierId | null) ?? null,
    autoSize: autoSizeOf(row),
    projectOrigin: row.project_origin,
    laneId: row.lane_id,
    laneName: row.lane_name,
    instanceId: retrying ? null : row.instance_id,
    // A computer with nothing on it (or a bot's) has no lane's facts: an app that reads `request` sees none.
    request: row.kind === "machine" || row.kind === "bot" ? null : parseJsonColumn<CloudServerLaunchRequest | null>(row.request_json, null, { launchId: row.launch_id, column: "request_json" }),
    approval: !neverJoined && row.state === "needs_approval" && row.approval_url && row.join_user_code
      ? { url: row.approval_url, userCode: row.join_user_code }
      : null,
    // An ended launch runs nothing: a stage it left running reads failed on a failed launch, and not started
    // (`pending`, drawn as a step not done) on one the person cancelled, which failed nowhere.
    stages: ended ? stages.map((stage) => (stage.status === "running" ? { ...stage, status: row.state === "cancelled" ? "pending" as const : "failed" as const } : stage)) : stages,
    sessionId: row.session_id,
    error: ended && computerInUse ? keptComputerError(error, row.kind) : error,
    signIn: row.state === "waiting_for_sign_in" ? signInOfRow(row) : null,
    endNote: signInEndNoteOf({ ...row, state: neverJoined || retryStopped ? "failed" : row.state }),
    machine: row.kind === "machine" ? machineFactsOf(row) : null,
    ...(row.kind === "bot" ? { bot: botLaunchFactsOf(row) } : {}),
    computerInUse,
    keptComputerId: row.state === "cancelled" && row.error === CLOUD_LAUNCH_CANCELLED_COMPUTER_KEPT ? row.instance_id : null,
    ...(row.kind !== "machine" && row.kind !== "bot" && row.request_json?.includes('"os":"mac"') ? { os: "mac" as const } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    expiresAt: row.expires_at,
  };
}

/**
 * A Mac launch's record with its Mac's state while it is made (queued,
 * starting), from its computer's row: what the launch card shows on its
 * computer step until the Mac's brain reports its own stages.
 */
export async function withMacFacts(env: CloudEnv, record: CloudLaunchRecord, userId: string): Promise<CloudLaunchRecord> {
  if (record.os !== "mac") return record;
  // The switch doesn't reach the account (any more): the record names nothing of the Mac.
  if (!await macReaches(env, userId)) {
    const { os: _os, mac: _mac, ...plain } = record;
    return plain;
  }
  if (!record.instanceId || !(record.state === "making" || record.state === "joining")) return { ...record, mac: null };
  const row = await env.DB.prepare("select * from cloud_computers where instance_id = ? and deleted_at is null").bind(record.instanceId).first<ComputerRow>();
  if (!row || !isMacRow(row) || row.mac_state === "running") return { ...record, mac: null };
  // The person stopped the Mac while its launch still joins: the card says so as Settings does.
  const personStopped = (await macsStoppedByPerson(env, [row])).has(row.instance_id);
  return { ...record, mac: macStateForClient(row, personStopped) };
}

/**
 * The join code for a Mac's first boot (`bootMac`), worked out again from
 * the launch's kept salt (the code is never stored): only while the launch
 * still joins on this computer. Null otherwise (a later boot of a signed-in
 * brain needs none).
 */
export async function macBootJoinCode(env: CloudEnv, launchId: string, instanceId: string, now: number): Promise<string | null> {
  const row = await readLaunch(env, launchId);
  if (!row || !row.join_salt || row.instance_id !== instanceId) return null;
  if (!(row.state === "joining" || row.state === "needs_approval")) return null;
  if (row.join_expires_at != null && row.join_expires_at <= now) return null;
  if (!await launchCodeStillJoins(env, row)) return null;
  return joinCodeOf(env, launchId, row.join_salt);
}

/** A `machine` launch's facts, kept in its `request_json`. */
function machineFactsOf(row: LaunchRow): CloudMachineLaunchFacts | null {
  const raw = parseJsonColumn<Record<string, unknown> | null>(row.request_json, null, { launchId: row.launch_id, column: "request_json" });
  if (!raw) return null;
  return {
    type: raw.type === "vm" ? "vm" : "default",
    name: typeof raw.name === "string" ? raw.name : "DAEX computer",
    movedFrom: typeof raw.movedFrom === "string" ? raw.movedFrom : null,
  };
}

function signInOfRow(row: LaunchRow): CloudLaunchSignIn | null {
  const stored = parseJsonColumn<CloudLaunchSignIn | null>(row.sign_in_json, null, { launchId: row.launch_id, column: "sign_in_json" });
  if (!stored) return null;
  // The server's own facts are added on a read (`withSignInFacts`); never what a computer wrote.
  const { freeModel: _freeModel, ownComputer: _ownComputer, charge: _charge, ...signIn } = stored;
  return signIn;
}

/** `declined`: they run here, and the account's stored answer is no; `consent`: no answer yet. */
export type FreeModelGate = { kind: "ok" } | { kind: "consent" } | { kind: "declined" } | { kind: "unavailable"; message: string };

/**
 * What the step shows that only the account knows. `daex`: the DAEX Free
 * Model the step can offer, with the account's gate for it; null when they
 * don't reach the account (`freeModelGateOf` answers `unavailable`).
 */
export type SignInExtras = {
  daex: { model: { modelId: string; label: string }; gate: Exclude<FreeModelGate, { kind: "unavailable" }> } | null;
  ownComputer: boolean;
};

/**
 * Whether DAEX Free Models can take a chat for this account now, from its
 * `freeModels` state: unavailable (not listed here, locked, paused), else the
 * account's answer. The one rule for the step's offer and its move.
 */
export function freeModelGateOf(free: CloudFreeModelsState | null | undefined): FreeModelGate {
  if (!free || !free.available) return { kind: "unavailable", message: "DAEX Free Models aren't available for your account here." };
  if (free.locked) return { kind: "unavailable", message: free.locked.sentence };
  if (free.throttle === "paused") return { kind: "unavailable", message: "DAEX Free Models are paused for your account right now." };
  if (free.consent === "declined") return { kind: "declined" };
  if (free.consent !== "granted") return { kind: "consent" };
  return { kind: "ok" };
}

/** The first DAEX Free Model: what a chat switches to from its sign-in step while DAEX Free Models can take it. */
const SWITCH_FREE_MODEL = ADE_FREE_MODELS[0]!;

/**
 * OpenCode Zen's free model (no key, no ads; OpenCode is in every DAEX Cloud
 * image): what the step offers and switches to, for a client that knows it,
 * when DAEX Free Models can't take the chat (their switch, the country, a
 * lock, a pause) or the account said no to them. Always
 * `FREE_MODEL_FALLBACK_DEFAULT_ID`: the server has no copy of the model
 * manifest's `defaults.free`, which a client's new chat prefers
 * (`zenFreeDefaultModelId`), so the two can name different Zen models.
 */
const ZEN_SWITCH_MODEL = {
  modelId: FREE_MODEL_FALLBACK_DEFAULT_ID,
  label: getModelById(FREE_MODEL_FALLBACK_DEFAULT_ID)?.displayName ?? "Big Pickle",
};

/**
 * Whether this launch's chat can still move to a free model: a new chat, not
 * on a free model already (a DAEX Free Model or Zen's). A launch that
 * continues a saved chat (`continueChat`, the queued message's card) keeps
 * its chat's provider: it gets the step, not the move.
 */
function canSwitchToFreeModel(row: LaunchRow, request: CloudServerLaunchRequest | null): boolean {
  return row.kind === "chat" && row.state === "waiting_for_sign_in" && request?.chat != null && request.continueChat == null
    && !isFreeModelId(request.chat.modelId);
}

/**
 * Adds the server's facts to a waiting launch's sign-in: the cost line (from
 * its computer), the free-model way out and the own-computer line (from the
 * account, read once for all launches of a request). Never fails the read.
 */
async function withSignInFacts<T extends { signIn?: CloudLaunchSignIn | null; state?: string; endNote?: string | null }>(
  env: CloudEnv,
  rows: Array<{ row: LaunchRow; answer: T }>,
  deps: Pick<LaunchRouteDeps, "signInExtras" | "zenFreeModel">,
): Promise<void> {
  // An ended wait that had no free window: its note reads the computer's rate (a deleted computer's row stays).
  for (const { row, answer } of rows) {
    if (answer.endNote || !row.instance_id || row.sign_in_free_at != null || row.sign_in_charged_at != null) continue;
    // Ended IN its sign-in step: the step was still running (or failed) when the launch ended, not finished.
    const reachedSignIn = parseJsonColumn<CloudLaunchStage[]>(row.stages_json, [], { launchId: row.launch_id, column: "stages_json" })
      .some((stage) => stage.id === SIGN_IN_STAGE_ID && (stage.status === "running" || stage.status === "failed"));
    if (!reachedSignIn || (answer.state !== "failed" && answer.state !== "cancelled")) continue;
    const computer = await env.DB.prepare("select multiplier_milli from cloud_computers where instance_id = ? and user_id = ?")
      .bind(row.instance_id, row.user_id).first<Pick<ComputerRow, "multiplier_milli">>().catch(() => null);
    answer.endNote = signInChargedEndNoteOf({ ...row, state: answer.state }, reachedSignIn, computer);
  }
  const waiting = rows.filter((entry) => entry.answer.signIn);
  if (!waiting.length) return;
  // Null: the account wasn't read, so no free way out is named (the move itself still asks the gate).
  let extras: SignInExtras | null = null;
  try {
    extras = (await deps.signInExtras?.()) ?? null;
  } catch (error) {
    reportCloudFailure("cloud.sign_in_extras_failed", { message: error instanceof Error ? error.name : "unknown" });
  }
  // A client that knows Zen's free model: Zen when DAEX Free Models don't reach the account or it said no
  // to them; else the DAEX Free Model (the move asks for a missing yes). Any other client: the DAEX Free
  // Model when they reach the account, else nothing (it says "free with ads" under the offer).
  const daex = extras?.daex && !(deps.zenFreeModel && extras.daex.gate.kind === "declined") ? extras.daex.model : null;
  const offered = extras ? daex ?? (deps.zenFreeModel ? ZEN_SWITCH_MODEL : null) : null;
  for (const { row, answer } of waiting) {
    const computer = row.instance_id ? await ownedComputer(env, row.user_id, row.instance_id).catch(() => null) : null;
    const request = parseJsonColumn<CloudServerLaunchRequest | null>(row.request_json, null, { launchId: row.launch_id, column: "request_json" });
    answer.signIn = {
      ...answer.signIn!,
      freeModel: offered && canSwitchToFreeModel(row, request) ? offered : null,
      ownComputer: extras?.ownComputer ?? false,
      charge: signInChargeOf(row, computer),
    };
  }
}

/** The computer's stage for its provider sign-in step (`SIGN_IN_STAGE` in ade-cli). */
const SIGN_IN_STAGE_ID = "sign_in";

/** The step's event, with the launch's provider. Never fails the caller. */
function noteSignInStep(env: CloudEnv, deps: Pick<LaunchRouteDeps, "waitUntil">, row: LaunchRow, step: CloudSignInStep, client: "desktop" | "web" | "ios" | "computer", now: number): void {
  try {
    const request = parseJsonColumn<CloudServerLaunchRequest | null>(row.request_json, null, { launchId: row.launch_id, column: "request_json" });
    captureCloudSignInStep(env, deps.waitUntil, row.user_id, { step, provider: request?.chat?.provider ?? null, client }, row.launch_id, now);
  } catch {
    // An event is never worth a failed request.
  }
}

/** One row of `GET /cloud/launches?active=1`. */
function summaryOf(row: LaunchRow, now: number): CloudLaunchSummary {
  const record = recordOf(row, now);
  const running = record.stages.find((stage) => stage.status === "running" || stage.status === "failed");
  return {
    launchId: record.launchId,
    state: record.state,
    kind: record.kind,
    projectOrigin: record.projectOrigin,
    laneId: record.laneId,
    laneName: record.laneName,
    instanceId: record.instanceId,
    approval: record.approval,
    sessionId: record.sessionId,
    error: record.error,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    stage: running ?? record.stages[record.stages.length - 1] ?? null,
    signIn: record.signIn ?? null,
    endNote: record.endNote ?? null,
    // A cancel's warning reads these from the list too (`daex cloud jobs cancel`, the phone).
    computerInUse: record.computerInUse ?? false,
    keptComputerId: record.keptComputerId ?? null,
    provider: record.request?.chat?.provider ?? null,
    modelId: record.request?.chat?.modelId ?? null,
  };
}

function autoSizeOf(row: LaunchRow): CloudLaunchAutoSize | null {
  if (row.auto_size !== "remembered" && row.auto_size !== "setup_memory") return null;
  return { from: CLOUD_AUTO_SIZE.from, to: CLOUD_AUTO_SIZE.to, why: row.auto_size };
}

/* ---- Sizing itself (CLOUD_AUTO_SIZE) ---- */

/** The setup a launch runs, as `cloud_repo_sizes.setup_key` keys it: its lane template's id, or '' for the project's default. */
function setupKeyOf(request: CloudServerLaunchRequest | null): string {
  const laneConfig = request?.launch?.laneConfig;
  const templateId = laneConfig && typeof laneConfig === "object" ? (laneConfig as Record<string, unknown>).templateId : null;
  return shortString(templateId, 120) ?? "";
}

/**
 * The size a launch starts at: Medium for a default-size Small whose
 * repository's setup (same account, origin and lane template) needed Medium
 * within `CLOUD_AUTO_SIZE_MEMORY_MS`; otherwise the size it asked for. Medium
 * uses hours, so an account out of hours for it stays at Small (its create
 * would be refused `out_of_hours`; Small may still run). A remembered size
 * that can't be read starts at the size asked for, and the launch's setup
 * moves it up again if it needs to.
 */
async function startSizeOf(env: CloudEnv, userId: string, parsed: CloudServerLaunchRequest, now: number): Promise<{ sizeId: CloudTierId; remembered: boolean }> {
  if (parsed.sizeChoice !== "default" || parsed.sizeId !== CLOUD_AUTO_SIZE.from) return { sizeId: parsed.sizeId, remembered: false };
  try {
    const row = await env.DB.prepare(`
      select size_id from cloud_repo_sizes where user_id = ? and project_origin in (select value from json_each(?)) and setup_key = ? and recorded_at > ?
      order by recorded_at desc limit 1
    `).bind(userId, JSON.stringify(await projectKeysOf(env.DB, userId, parsed.project.origin)), setupKeyOf(parsed), now - CLOUD_AUTO_SIZE_MEMORY_MS).first<{ size_id: string }>();
    if (row?.size_id === CLOUD_AUTO_SIZE.to) {
      const medium = cloudSizeForTier(CLOUD_AUTO_SIZE.to)!;
      const account = await loadAccount(env, userId, now);
      const liveUsed = liveUsedMilli(account, await listComputers(env, userId), now) + await unsettledPhoneMilli(env, account, now);
      if (!isOutOfHoursFor(account, liveUsed, medium.multiplierMilli)) return { sizeId: CLOUD_AUTO_SIZE.to, remembered: true };
    }
  } catch (error) {
    reportCloudFailure("cloud.launch_repo_size_read_failed", { message: error instanceof Error ? error.message : "unknown" });
  }
  return { sizeId: parsed.sizeId, remembered: false };
}

/**
 * The disk this repository's setup (same account, origin and lane template)
 * grew its computer to within `CLOUD_AUTO_SIZE_MEMORY_MS`, or null. A read
 * that fails (the table not there yet) is null: the launch starts at 4 GB.
 */
async function rememberedSetupDiskGb(env: CloudEnv, userId: string, parsed: CloudServerLaunchRequest, now: number): Promise<number | null> {
  try {
    const row = await env.DB.prepare(`
      select max(disk_gb) as disk_gb from cloud_repo_disks where user_id = ? and project_origin in (select value from json_each(?)) and setup_key = ? and recorded_at > ?
    `).bind(userId, JSON.stringify(await projectKeysOf(env.DB, userId, parsed.project.origin)), setupKeyOf(parsed), now - CLOUD_AUTO_SIZE_MEMORY_MS).first<{ disk_gb: number | null }>();
    return typeof row?.disk_gb === "number" ? row.disk_gb : null;
  } catch (error) {
    reportCloudFailure("cloud.launch_repo_disk_read_failed", { message: error instanceof Error ? error.message : "unknown" });
    return null;
  }
}

/**
 * Remembers `diskGb` for the repository of the launch still setting up on
 * `computer` (its agent not started), after the provider grew that disk.
 * A grow outside a launch's setup (later work, a person's) records nothing.
 * Best effort: a failure is reported, never thrown, so the grow stands.
 */
export async function rememberLaunchSetupDisk(env: CloudEnv, computer: ComputerRow, diskGb: number, now: number): Promise<void> {
  try {
    const row = await env.DB.prepare(`
      select launch_id, project_origin, request_json from cloud_launches
      where instance_id = ? and user_id = ? and project_origin is not null
        and state not in ('draft', 'done', 'failed', 'cancelled', 'retrying')
        and not exists (
          select 1 from json_each(case when json_valid(stages_json) then stages_json else '[]' end)
          where json_extract(value, '$.id') = ? and coalesce(json_extract(value, '$.status'), 'pending') <> 'pending'
        )
      order by created_at desc limit 1
    `).bind(computer.instance_id, computer.user_id, AGENT_STAGE).first<{ launch_id: string; project_origin: string; request_json: string | null }>();
    if (!row) return;
    const request = parseJsonColumn<CloudServerLaunchRequest | null>(row.request_json, null, { launchId: row.launch_id, column: "request_json" });
    // The most this repository's setup needed: a launch that started smaller (the plan's
    // leftover, the 4 GB fallback) and grew only partway never lowers it, and leaves the
    // peak's own date and launch, so an old peak still ages out of the memory window. A
    // row past the window is replaced, as `rememberedSetupDiskGb` no longer reads it.
    // Every `cloud_repo_disks.*` here is the row before this update.
    const keepsPeak = "cloud_repo_disks.recorded_at > ? and cloud_repo_disks.disk_gb > excluded.disk_gb";
    const windowStart = now - CLOUD_AUTO_SIZE_MEMORY_MS;
    await env.DB.prepare(`
      insert into cloud_repo_disks (user_id, project_origin, setup_key, disk_gb, launch_id, recorded_at) values (?, ?, ?, ?, ?, ?)
      on conflict (user_id, project_origin, setup_key) do update set
        disk_gb = case when ${keepsPeak} then cloud_repo_disks.disk_gb else excluded.disk_gb end,
        launch_id = case when ${keepsPeak} then cloud_repo_disks.launch_id else excluded.launch_id end,
        recorded_at = case when ${keepsPeak} then cloud_repo_disks.recorded_at else excluded.recorded_at end
    `).bind(computer.user_id, row.project_origin, setupKeyOf(request), diskGb, row.launch_id, now, windowStart, windowStart, windowStart).run();
    logCloud("cloud.launch_repo_disk_recorded", { launchId: row.launch_id, diskGb });
  } catch (error) {
    reportCloudFailure("cloud.launch_repo_disk_write_failed", { message: error instanceof Error ? error.message : "unknown" });
  }
}

/**
 * Whether `computer` may move from Small to Medium for `launchId`'s setup
 * (a resize with `{ origin: "auto", launchId }`): the launch is this
 * account's, this computer is its computer, its size was ADE's default and
 * it hasn't moved up yet. On yes, the statements that record the move with
 * the resize's own batch (the launch's size, and the repository remembered),
 * so a resize the provider refused records nothing.
 */
export async function launchAutoSizeCheck(
  env: CloudEnv,
  computer: ComputerRow,
  launchId: string,
  to: { tier: CloudTierId | null },
  now: number,
): Promise<{ ok: true; statements: D1PreparedStatement[] } | { ok: false; reason: CloudAutoSizeRefusal }> {
  const row = UUID.test(launchId) ? await readLaunch(env, launchId) : null;
  if (!row || row.user_id !== computer.user_id || row.instance_id !== computer.instance_id) return { ok: false, reason: "not_launch" };
  if (row.state === "cancelled" || row.state === "retrying" || row.state === "draft") return { ok: false, reason: "not_launch" };
  const request = parseJsonColumn<CloudServerLaunchRequest | null>(row.request_json, null, { launchId, column: "request_json" });
  const choice = request?.sizeChoice ?? "picked";
  if (choice !== "default") return { ok: false, reason: choice === "capped" ? "capped" : "picked" };
  // One step, once: a launch already at Medium (moved, or started there from memory), or a computer that isn't a Small.
  const small = cloudSizeForTier(CLOUD_AUTO_SIZE.from)!;
  if (
    row.size_id !== CLOUD_AUTO_SIZE.from
    || to.tier !== CLOUD_AUTO_SIZE.to
    || computer.type !== small.type || computer.cpu !== small.cpu || computer.memory_gb !== small.memoryGb
  ) {
    return { ok: false, reason: "moved" };
  }
  const origin = row.project_origin ?? request?.project.origin ?? null;
  return {
    ok: true,
    statements: [
      // Only the row this check read: a second move that raced this one finds it Medium already.
      env.DB.prepare("update cloud_launches set size_id = ?, auto_size = 'setup_memory', updated_at = ? where launch_id = ? and size_id = ?")
        .bind(CLOUD_AUTO_SIZE.to, now, launchId, CLOUD_AUTO_SIZE.from),
      ...(origin
        ? [env.DB.prepare(`
            insert into cloud_repo_sizes (user_id, project_origin, setup_key, size_id, launch_id, recorded_at) values (?, ?, ?, ?, ?, ?)
            on conflict (user_id, project_origin, setup_key) do update set size_id = excluded.size_id, launch_id = excluded.launch_id, recorded_at = excluded.recorded_at
          `).bind(computer.user_id, origin, setupKeyOf(request), CLOUD_AUTO_SIZE.to, launchId, now)]
        : []),
    ],
  };
}

/** The launch still continuing this chat on this lane (`continueChat`), if one is. */
export async function activeContinueLaunch(env: CloudEnv, userId: string, laneId: string, chatId: string): Promise<LaunchRow | null> {
  return await env.DB.prepare(`
    select * from cloud_launches where user_id = ? and lane_id = ? and continue_chat_id = ? and state not in ('failed', 'cancelled', 'done')
    order by created_at desc limit 1
  `).bind(userId, laneId, chatId).first<LaunchRow>();
}

export async function readLaunch(env: CloudEnv, launchId: string): Promise<LaunchRow | null> {
  return await env.DB.prepare("select * from cloud_launches where launch_id = ?").bind(launchId).first<LaunchRow>();
}

/** The caller's own launch, or null: another account's launch doesn't exist for it. */
async function ownLaunch(env: CloudEnv, userId: string, launchId: string): Promise<LaunchRow | null> {
  if (!UUID.test(launchId)) return null;
  const row = await readLaunch(env, launchId);
  return row && row.user_id === userId ? row : null;
}

/**
 * `github.com/owner/name` of one of the account's projects (a merged one
 * names the project it became), or null: not the account's, removed, or not
 * on github.com.
 */
async function accountProjectOrigin(env: CloudEnv, userId: string, raw: unknown): Promise<string | null> {
  if (typeof raw !== "string" || !raw.trim() || raw.length > 80) return null;
  let id = raw.trim();
  for (let hop = 0; hop < 3; hop += 1) {
    const row = await env.DB.prepare("select host, owner, name, removed_at, merged_into from account_projects where user_id = ? and id = ?")
      .bind(userId, id).first<{ host: string; owner: string; name: string; removed_at: number | null; merged_into: string | null }>();
    if (!row) return null;
    if (row.merged_into) {
      id = row.merged_into;
      continue;
    }
    if (row.removed_at != null || row.host.toLowerCase() !== "github.com") return null;
    return githubOriginOf(`github.com/${row.owner}/${row.name}`);
  }
  return null;
}

/** The made computer's name: the lane's, as the desktop names a lane's computer. */
const computerNameOf = (laneName: string): string => laneName.replace(/\s+/g, " ").trim().slice(0, 60) || "DAEX computer";

/* ---- Start ---- */

/** How much longer a Mac launch's join window stays open: the longest a start waits for a free Mac. */
const MAC_QUEUE_JOIN_GRACE_MS = 60 * 60_000;

async function handleStart(request: Request, env: CloudEnv, userId: string, deps: LaunchRouteDeps): Promise<Response> {
  const body = await readJson(request);
  if (!body) return badRequest(UNREADABLE_REQUEST_MESSAGE);
  if (body.kind === "machine") return await handleMachineStart(env, userId, body, deps);
  if (body.kind === "bot") return await handleBotStart(env, userId, body, deps);
  // One of the account's projects, named by id (the web, the phone): its GitHub origin.
  const project = body.project && typeof body.project === "object" ? body.project as Record<string, unknown> : null;
  if (project?.accountProjectId != null) {
    const origin = await accountProjectOrigin(env, userId, project.accountProjectId);
    if (!origin) return badRequest("That project isn't one of your GitHub projects.");
    if (project.origin != null && githubOriginOf(project.origin) !== origin) return badRequest("The project and its origin don't match.");
    body.project = { origin };
  }
  const parsed = parseLaunchRequest(body);
  if (typeof parsed === "string") return badRequest(parsed);
  // A person's chat on an ADE Free Model: the launch says they watch it until the chat reports itself (`freeModels.ts`).
  if (parsed.chat && isAdeFreeModelId(parsed.chat.modelId) && (!parsed.madeBy || parsed.madeBy.kind === "person")) {
    await noteFreeModelLaunch(env, userId, request, parsed.launchId, deps.now).catch((error: unknown) => {
      reportCloudFailure("cloud.free_models.launch_note_failed", { message: error instanceof Error ? error.message : "unknown" });
    });
  }
  // The Mac exists only for an account the switch reaches: anyone else hears the plain size refusal.
  if (parsed.os === "mac" && !await macReaches(env, userId)) return badRequest("That size isn't one DAEX Cloud offers.");
  let restarted = false;
  if (body.retry === true) {
    const answer = await restartFailedLaunch(env, userId, parsed.launchId, deps);
    if (answer instanceof Response) return answer;
    restarted = answer === "restarted";
  }
  return await startServerLaunch(env, userId, parsed, deps, { restarted, request });
}

/** Whether the computer reported its agent's stage: from then on the lane is the person's, never deleted for them. */
function agentStartedIn(row: LaunchRow): boolean {
  const stages = parseJsonColumn<CloudLaunchStage[]>(row.stages_json, [], { launchId: row.launch_id, column: "stages_json" });
  return stages.some((stage) => stage.id === AGENT_STAGE && stage.status !== "pending");
}

/**
 * A Retry of a launch whose computer failed before its agent started (it
 * couldn't join in time, clone or start): the failed computer is deleted,
 * and the launch goes back to `making` with no computer, which the start
 * below then makes again, under the same id. A computer the person used
 * (`launchComputerInUse`) is kept instead, as a plain computer of the
 * account, and the new one is made beside it within the computer limit.
 * Anything else (still running,
 * finished, an agent that started) is left as it is, and the start answers
 * it.
 *
 * The retry is claimed first, against the row this read saw: a join or a
 * report that landed since wins, and its computer is kept. The claim marks
 * the launch `retrying` and keeps the old computer on it until the delete
 * finishes, so another start answers the launch instead of making or
 * adopting a computer, and the old computer's reports and joins are
 * refused. The record's deadline starts again. A delete the provider
 * refuses puts the launch back as failed with that computer, so a later
 * Retry deletes it instead of leaving it on the account.
 */
async function restartFailedLaunch(env: CloudEnv, userId: string, launchId: string, deps: LaunchRouteDeps): Promise<Response | "restarted" | null> {
  const row = await ownLaunch(env, userId, launchId);
  if (!row) return null;
  const failed = row.state === "failed" || joinNeverFinished(row, deps.now)
    || (row.state === "retrying" && retryHoldStopped(row, deps.now));
  if (!failed || agentStartedIn(row)) return null;
  // A Retry makes a new computer: refused before the failed one is deleted.
  const refusal = await deps.refuseNewLaunch?.();
  if (refusal) return refusal;
  // A computer the person used stays theirs: the Retry makes a new one beside it, so the computer limit counts both.
  const keep = row.instance_id != null && await ownedComputer(env, userId, row.instance_id) != null && await launchComputerInUse(env, row, deps.now);
  if (keep) {
    const atLimit = await deps.computerLimitRefusal?.();
    if (atLimit) return atLimit;
  }
  if (row.instance_id && !keep && !deps.provider) return fail("unavailable", "DAEX Cloud can't delete the failed computer right now. Try again soon.", 503);
  // One live launch per continued chat: a newer send already started another one, and the chat's messages go there.
  const continuing = () => fail("computer_busy", "This chat already continues on another new computer. Its messages go there.", 409);
  if (row.continue_chat_id && row.lane_id) {
    const other = await activeContinueLaunch(env, userId, row.lane_id, row.continue_chat_id);
    if (other && other.launch_id !== row.launch_id) return continuing();
  }
  const claim = () => env.DB.prepare(`
    update cloud_launches set state = 'retrying', join_expires_at = null, join_used_at = null, join_rejoins = 0,
      join_user_code = null, approval_url = null, stages_json = null, error = null, session_id = null, sign_in_json = null, updated_at = ?, expires_at = ?
    where launch_id = ? and user_id = ? and updated_at = ? and state = ?
  `).bind(deps.now, deps.now + CLOUD_LAUNCH_RECORD_TTL_MS, launchId, userId, row.updated_at, row.state).run();
  let claimed: Awaited<ReturnType<typeof claim>>;
  try {
    claimed = await claim();
  } catch (error) {
    // A send started the other launch between the read above and this claim (`cloud_launches_continue`).
    if (row.continue_chat_id && error instanceof Error && /UNIQUE/i.test(error.message)) return continuing();
    throw error;
  }
  if ((claimed.meta?.changes ?? 0) !== 1) return null;
  if (row.instance_id && keep) {
    // A plain computer of the account from here: the Retry's create can't take it back as its own (`replayRequest`).
    await env.DB.prepare("update cloud_computers set request_id = null where instance_id = ? and user_id = ? and request_id = ?")
      .bind(row.instance_id, userId, launchId).run();
    logCloud("cloud.launch_computer_kept", { launchId, instanceId: row.instance_id, why: "retry" });
  } else if (row.instance_id) {
    try {
      await deleteLaunchComputer(env, deps.provider!, row, deps.now, { who: "launch_retry", reason: "launch_retried" });
    } catch (error) {
      // Back as it failed, holding its computer (a cancel meanwhile keeps its own state).
      await env.DB.prepare(`
        update cloud_launches set state = 'failed', error = ?, updated_at = ? where launch_id = ? and user_id = ? and state = 'retrying'
      `).bind(row.error ?? "The launch's computer failed.", deps.now, launchId, userId).run();
      reportCloudFailure("cloud.launch_retry_delete_failed", { launchId, code: error instanceof Error ? error.name : "unknown" });
      return fail("unavailable", "DAEX Cloud can't delete the failed computer right now. Try again soon.", 503);
    }
  }
  // Released for the start below; a cancel that landed meanwhile keeps the launch cancelled.
  const released = await env.DB.prepare(`
    update cloud_launches set state = 'making', instance_id = null, sign_in_free_at = null, sign_in_used_at = null, computer_used_at = null, updated_at = ?
    where launch_id = ? and user_id = ? and state = 'retrying'
  `).bind(deps.now, launchId, userId).run();
  if ((released.meta?.changes ?? 0) !== 1) return null;
  // Pricing v3: the first message counted as the proof of the failed computer, deleted or kept (`countStoredFirstProof`).
  // It moves to the Retry's computer: without this, `firstMessageRate` sees it counted, so the new computer
  // starts at the full price, and a Free Small at 0 credits is refused. Only the failed computer's row goes,
  // and a kept computer's ad window ends with it, so one live computer holds the proof at a time and Retries
  // never add a second ad price. One that ran at the price with ads still counts the window it opened, so the
  // Retry's create uses one more of the account's (`releaseFirstProof`). The id is
  // the stored first start's (as `startServerLaunch` counted it), never one the Retry's body names.
  const stored = row.instance_id ? parseJsonColumn<CloudServerLaunchRequest | null>(row.request_json, null, { launchId, column: "request_json" }) : null;
  const firstMessageId = stored?.chat ? stored.chat.messageId ?? launchId : null;
  if (row.instance_id && firstMessageId) {
    await releaseFirstProof(env as GravityEnv, userId, row.instance_id, firstMessageId, deps.now);
  }
  logCloud("cloud.launch_retried", { userId, launchId, instanceId: row.instance_id });
  return "restarted";
}

/**
 * Starts one launch, as `POST /cloud/launches` does: for the route, and for
 * an automation's run (C9) with no request. The same checks, the same one
 * create path; 201 for a computer this call made, 200 for a launch that was
 * already started, or the refusal.
 */
export async function startServerLaunch(
  env: CloudEnv,
  userId: string,
  parsed: ParsedLaunchRequest,
  deps: LaunchRouteDeps,
  /**
   * `restarted`: this start follows a Retry that deleted the launch's failed computer (`restartFailedLaunch`).
   * `request`: a person's own start (the route), whose first message is its new computer's ad-price proof.
   */
  options: { restarted?: boolean; request?: Request } = {},
): Promise<Response> {
  const { now } = deps;
  const launchId = parsed.launchId;

  const existing = await readLaunch(env, launchId);
  // A Retry of a chat the person moved to a free model: the request the record holds is what runs.
  if (options.restarted && existing) {
    const kept = keepFreeModelMove(existing, parsed);
    // The person watches the DAEX Free Model the Retry starts (`freeModels.ts`): its first note may be too old to claim.
    if (kept !== parsed && isAdeFreeModelId(kept.chat?.modelId) && options.request && (!parsed.madeBy || parsed.madeBy.kind === "person")) {
      await noteFreeModelLaunch(env, userId, options.request, launchId, now).catch((error: unknown) => {
        reportCloudFailure("cloud.free_models.launch_note_failed", { message: error instanceof Error ? error.message : "unknown" });
      });
    }
    parsed = kept;
  }
  // The id finds a computer in the shared provider list, so it can only ever be one account's.
  if (existing && existing.user_id !== userId) return badRequest("That launch id can't be used.");
  // The same launch again answers what it is now. A start whose create didn't
  // finish (`making` with no computer) goes on, and the create's own replay
  // gives back a computer an earlier attempt made.
  if (existing && existing.state !== "draft" && !(existing.state === "making" && !existing.instance_id)) {
    return json(recordOf(existing, now), 200);
  }
  // One launch continues one chat on one lane: a second start (another device, a resend) answers the first.
  if (parsed.continueChat && (!existing || existing.state === "draft")) {
    const running = await activeContinueLaunch(env, userId, parsed.lane.id, parsed.continueChat.chatId);
    if (running) return json(recordOf(running, now), 200);
  }
  // Only a launch that is new here: a start of one already making its computer goes on to the create's replay.
  if (!existing || existing.state === "draft") {
    const refusal = await deps.refuseNewLaunch?.();
    if (refusal) return refusal;
  }
  if (!deps.provider) return fail("unavailable", "DAEX Cloud can't make a computer right now. Try again soon.", 503);
  if (!env.CLOUD_LAUNCH_JOIN_KEY?.trim()) {
    reportCloudFailure("cloud.launch_join_key_missing");
    return fail("unavailable", "DAEX Cloud can't start a lane here right now. Try again soon.", 503);
  }

  // A private repository with no git credential that follows the account: refused before anything is made.
  if (deps.gitCheck) {
    const git = await deps.gitCheck(parsed.project.origin);
    if (!git.ok) {
      logCloud("cloud.launch_refused_git", { userId, launchId, reason: git.code });
      // `github_app_not_installed` carries the page that installs the App (`installUrl`).
      return fail(git.code, git.message, 403, git.installUrl ? { installUrl: git.installUrl } : undefined);
    }
  }

  // Files first: each one named must already be here, at the size it says (checked in parallel).
  const attachments = parsed.chat?.attachments ?? [];
  if (attachments.length) {
    const bucket = env.CLOUD_CHATS;
    const heads = bucket
      ? await Promise.all(attachments.map((file) => bucket.head(r2KeyOf(userId, launchId, file.fileId))))
      : attachments.map(() => null);
    for (let index = 0; index < attachments.length; index += 1) {
      const file = attachments[index]!;
      const head = heads[index];
      if (!head || head.size !== file.sizeBytes) return badRequest(`Upload "${file.name}" first, then start the launch.`);
    }
  }

  const requestJson = JSON.stringify(parsed);
  const expiresAt = now + CLOUD_LAUNCH_RECORD_TTL_MS;
  // A default-size Small of a repository whose setup needed Medium starts at Medium (the request keeps what was asked).
  let salt = newJoinSalt();
  const [start, initialJoinCode] = await Promise.all([
    startSizeOf(env, userId, parsed, now),
    joinCodeOf(env, launchId, salt),
  ]);
  const autoSize = start.remembered ? "remembered" : null;
  let sizeId = start.sizeId;
  // The join code's salt and hash land with the claim, before the provider is
  // called, so a retry after a lost create answer works the same code out again.
  let joinCode = initialJoinCode!;
  // One write: a draft becomes the launch, or a new row is the launch. A start
  // racing this one changes nothing here, goes on into the create, and is
  // answered by its replay (409 while the first create is in flight).
  const claim = async () => await env.DB.prepare(`
    insert into cloud_launches (launch_id, user_id, state, kind, size_id, auto_size, project_origin, lane_id, lane_name, request_json, join_salt, join_hash, created_at, updated_at, expires_at,
      continue_machine_key, continue_chat_id)
    values (?, ?, 'making', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    on conflict (launch_id) do update set state = 'making', kind = excluded.kind, size_id = excluded.size_id, auto_size = excluded.auto_size,
      project_origin = excluded.project_origin, lane_id = excluded.lane_id, lane_name = excluded.lane_name,
      request_json = excluded.request_json, join_salt = excluded.join_salt, join_hash = excluded.join_hash,
      updated_at = excluded.updated_at, expires_at = excluded.expires_at,
      continue_machine_key = excluded.continue_machine_key, continue_chat_id = excluded.continue_chat_id
    where cloud_launches.user_id = excluded.user_id and cloud_launches.state = 'draft'
  `).bind(
    launchId, userId, parsed.kind, start.sizeId, autoSize, parsed.project.origin, parsed.lane.id, parsed.lane.name, requestJson, salt, await sha256Hex(joinCode), now, now, expiresAt,
    parsed.continueChat?.machineKey ?? null, parsed.continueChat?.chatId ?? null,
  ).run();
  let claimed: D1Result;
  try {
    claimed = await claim();
  } catch (error) {
    // Two starts raced to continue the same chat: the unique index let one in, and this one answers it.
    if (parsed.continueChat && error instanceof Error && /UNIQUE/i.test(error.message)) {
      const running = await activeContinueLaunch(env, userId, parsed.lane.id, parsed.continueChat.chatId);
      if (running) return json(recordOf(running, now), 200);
    }
    throw error;
  }
  const claimedDraft = existing?.state === "draft" && (claimed.meta?.changes ?? 0) === 1;
  if ((claimed.meta?.changes ?? 0) !== 1) {
    const row = await readLaunch(env, launchId);
    if (!row || row.user_id !== userId) return badRequest("That launch id can't be used.");
    // Not ours to make: another start holds it (or it's a retry of one that never got a computer).
    if (!(row.state === "making" && !row.instance_id)) return json(recordOf(row, now), 200);
    // A retry: the salt the first attempt kept, so the computer it may have made has this code.
    // Every claim writes the salt, so a `making` row always has one.
    if (!row.join_salt) {
      reportCloudFailure("cloud.launch_join_salt_missing", { launchId });
      return fail("unavailable", "DAEX Cloud can't start a lane here right now. Try again soon.", 500);
    }
    salt = row.join_salt;
    joinCode = (await joinCodeOf(env, launchId, salt))!;
    if (options.restarted) {
      // A Retry deleted the failed computer: nothing of the first attempt is
      // left to replay, so this start is a new one. It takes the size chosen
      // now (a repository that since needed Medium starts there) and the
      // request as sent now (its size choice is what a setup move checks:
      // an agent whose limits were lowered sends "capped").
      await env.DB.prepare(`
        update cloud_launches set size_id = ?, auto_size = ?, request_json = ?, updated_at = ?
        where launch_id = ? and user_id = ? and state = 'making' and instance_id is null
      `).bind(start.sizeId, autoSize, requestJson, now, launchId, userId).run();
    } else if (cloudSizeForTier(row.size_id)) {
      // A create still in flight, or one whose answer was lost: the computer it may have made is the size it chose.
      sizeId = row.size_id as CloudTierId;
    }
  }

  // The first message is row 1 of the launch's messages: sent once, as the chat's first message.
  // A draft's earlier start that was refused may have left one: the start that turned the
  // draft into the launch replaces it with its prompt, and so does a Retry (its prompt or
  // model may have changed, and the failed attempt's row 1 can't be delivered); any other
  // start keeps what is there.
  if (parsed.chat) {
    const first = firstMessageStatement(env, launchId, userId, parsed.chat, now);
    if (claimedDraft) await env.DB.batch([dropFirstMessageStatement(env, launchId), first]);
    else if (options.restarted) await env.DB.batch([dropFirstMessageStatement(env, launchId, "retry"), first]);
    else await first.run();
  }

  const size: CloudSize = parsed.os === "mac" ? MAC_SIZE : cloudSizeForTier(sizeId)!;
  const metadata: Record<string, string> = {
    [CLOUD_LANE_METADATA.laneId]: parsed.lane.id,
    [CLOUD_LANE_METADATA.laneName]: parsed.lane.name,
    [CLOUD_LANE_METADATA.projectOrigin]: parsed.project.origin,
    [CLOUD_LAUNCH_METADATA.launchId]: launchId,
    ...(parsed.madeBy?.kind === "automation" ? { ade_made_by_agent: "automation" } : {}),
    ...(parsed.madeBy?.kind === "agent" ? { ade_made_by_agent: parsed.madeBy.agent } : {}),
    ...(parsed.madeBy?.kind === "agent" && parsed.madeBy.chatSessionId ? { ade_made_by_chat: parsed.madeBy.chatSessionId } : {}),
    created_by: "ade",
    // The same id as the launch: a repeated start finds the computer it made.
    ade_request_id: launchId,
  };
  // A Mac may wait in line for a free Mac (up to an hour) before its brain can join: its window holds that long too.
  const joinExpiresAt = now + CLOUD_LAUNCH_JOIN_TTL_MS + (parsed.os === "mac" ? MAC_QUEUE_JOIN_GRACE_MS : 0);
  const joinHash = await sha256Hex(joinCode);
  // Pricing v3: a person's first message (never an automation's or an agent's) is the new computer's proof
  // (`adProof.ts`), under the launch id, or the chat's own for a resting chat the queue continues; never a
  // resting CLI's (full-price work). The app's later `/sent` of the same message is a repeat.
  const person = (!parsed.madeBy || parsed.madeBy.kind === "person") && parsed.continueChat?.kind !== "cli";
  const adProof = parsed.chat && person && options.request
    ? { request: options.request, chatId: parsed.continueChat?.chatId ?? launchId, messageId: parsed.chat.messageId }
    : undefined;
  const outcome = await deps.createComputer(userId, deps.provider, {
    ...(adProof ? { adProof } : {}),
    // The disk this repository's setup needed before: no fill, restart and setup again.
    setupDiskGb: await rememberedSetupDiskGb(env, userId, parsed, now),
    body: {
      name: computerNameOf(parsed.lane.name),
      type: size.type,
      resources: { cpu: size.cpu, memory: size.memoryGb },
      metadata,
      // A Mac has no public ports: its brain reaches the account outward, and its wake is a new Mac.
      ...(parsed.os === "mac" ? {} : { publicPorts: [{ port: WAKE_PORT, label: "ADE wake" }] }),
      // A Mac's drive brings its own DAEX, so the Linux image's launch floor doesn't move it to beta.
      channel: parsed.os === "mac" ? parsed.channel ?? "stable" : launchChannel(await readUpdateTargets(env), parsed.channel),
    },
    serverEnv: { [CLOUD_LAUNCH_ENV.launchId]: launchId, [CLOUD_LAUNCH_ENV.join]: joinCode },
    ...(parsed.os === "mac" ? { mac: true } : {}),
    // A computer this call made: its join window opens with the adoption, in
    // one batch. It holds exactly this call's code, so the hash is rewritten to
    // match it (a start retried across a key rotation works the code out under
    // the new key); a replay keeps the hash the first attempt wrote.
    onMade: (instance) => [
      env.DB.prepare(`
        update cloud_launches set instance_id = ?, join_hash = ?, join_expires_at = ?, join_used_at = null, join_rejoins = 0, join_user_code = null,
          state = case when state = 'making' then 'joining' else state end, updated_at = ?
        where launch_id = ?
      `).bind(instance.id, joinHash, joinExpiresAt, now, launchId),
    ],
  });
  if (outcome.kind === "replayed") {
    // An earlier start made this computer, with the code worked out from the same salt.
    await env.DB.prepare(`
      update cloud_launches set instance_id = coalesce(instance_id, ?), join_expires_at = coalesce(join_expires_at, ?),
        state = case when state = 'making' then 'joining' else state end, updated_at = ?
      where launch_id = ?
    `).bind(outcome.instance.id, joinExpiresAt, now, launchId).run();
  } else if (outcome.kind !== "made") {
    // Refused (hours, computers, disk): nothing was made, and the launch goes
    // back to what it was (a draft keeps its files), so the same start can be
    // sent again once the reason is gone. A create still in flight keeps it.
    if (outcome.kind === "refused") {
      // One batch, messages first: they go only while the launch is still this unmade start.
      if (existing?.state === "draft") {
        // Its first message goes too; the next start writes its own.
        await env.DB.batch([
          refusedStartMessagesStatement(env, launchId, "first"),
          env.DB.prepare("update cloud_launches set state = 'draft', expires_at = ?, updated_at = ? where launch_id = ? and state = 'making' and instance_id is null")
            .bind(existing.expires_at, now, launchId),
        ]);
      } else {
        // Its messages go with it; the same start sent again writes them again.
        await env.DB.batch([
          refusedStartMessagesStatement(env, launchId, "all"),
          env.DB.prepare("delete from cloud_launches where launch_id = ? and state = 'making' and instance_id is null").bind(launchId),
        ]);
      }
    }
    return createAnswerOf(outcome);
  }
  const after = (await readLaunch(env, launchId))!;
  // A cancel landed while the computer was being made: it goes now.
  if (after.state === "cancelled" && after.instance_id) await deleteLaunchComputer(env, deps.provider, after, deps.now, CANCEL_DELETE, { owe: true });
  logCloud("cloud.launch_started", { userId, launchId, instanceId: after.instance_id, launchKind: parsed.kind, replay: outcome.kind === "replayed" });
  return json(await withMacFacts(env, recordOf(after, now), userId), outcome.kind === "made" ? 201 : 200);
}

/* ---- A computer with nothing on it (`kind: "machine"`) ---- */

/**
 * The server setting that turns `machine` launches on: the ADE version that
 * runs them (`cloudBootLaunch.ts` signs in and stops). Unset (the default),
 * every `machine` launch, and so every server move, is refused with
 * `machine_launch_unavailable`, and an ADE app falls back to its own way.
 * Set, it is the new computer's `ADE_MIN_VERSION`: the image's entrypoint
 * installs it before the brain's first start, so an image whose own ADE
 * predates `machine` never reads the launch.
 */
export const MACHINE_LAUNCH_MIN_VERSION_SETTING = "machine_launch_min_version";
/** The same shape as a client's `ADE_MIN_VERSION` (`CLIENT_ENV` in routes.ts). */
const ADE_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?$/;

/** The ADE version a `machine` launch's computer installs, or null while they're off. */
export async function machineLaunchMinVersion(env: CloudEnv): Promise<string | null> {
  const value = (await readSetting(env, MACHINE_LAUNCH_MIN_VERSION_SETTING))?.trim() ?? "";
  return ADE_VERSION.test(value) ? value : null;
}

export const MACHINE_LAUNCH_UNAVAILABLE = "machine_launch_unavailable";
const machineLaunchUnavailable = () =>
  fail(MACHINE_LAUNCH_UNAVAILABLE, "Making a computer from here needs the next DAEX update. Try again after it ships.", 409);

/** A `machine` launch to start: from `POST /cloud/launches`, or a move's new computer (`moves.ts`). */
export type MachineLaunchInput = {
  launchId: string;
  size: CloudSize;
  name: string;
  /** The app's update track, as asked; left out is chosen as for any launch (`launchChannel`). */
  channel: CloudUpdateChannel | null;
  /** A move: the computer this one replaces. Its disk carries over, under the plan's limits as a move. */
  moveFromInstanceId?: string | null;
  /** More metadata for the computer (a move's lane facts, `ade_moved_from`). */
  metadata?: Record<string, string>;
};

/** `POST /cloud/launches` with `kind: "machine"`: a person's new computer, from the web or the phone. */
async function handleMachineStart(env: CloudEnv, userId: string, body: Record<string, unknown>, deps: LaunchRouteDeps): Promise<Response> {
  const launchId = typeof body.launchId === "string" ? body.launchId.trim().toLowerCase() : "";
  if (!UUID.test(launchId)) return badRequest("A launch needs a launch id (a UUID).");
  const size = body.sizeId == null ? cloudSizeForTier("small") : cloudSizeForTier(body.sizeId);
  if (!size) return badRequest("That size isn't one DAEX Cloud offers.");
  const madeBy = body.madeBy && typeof body.madeBy === "object" ? body.madeBy as Record<string, unknown> : null;
  if (madeBy && madeBy.kind !== "person") return fail("person_only", "Only you can make a new computer this way. Ask in DAEX.", 403);
  if (body.name != null && !shortString(body.name, 60)) return badRequest("That name isn't valid.");
  return await startMachineLaunch(env, userId, {
    launchId,
    size,
    name: shortString(body.name, 60) ?? "DAEX computer",
    channel: readUpdateChannel(body.channel),
  }, deps);
}

/**
 * Starts a `machine` launch: the same one create path, join code and records
 * as a lane's (`startServerLaunch`), with no project, lane or chat. 201 for a
 * computer this call made, 200 for the same launch again, or the refusal. The
 * computer signs in, writes its machine key, and reports `done`.
 */
export async function startMachineLaunch(env: CloudEnv, userId: string, input: MachineLaunchInput, deps: LaunchRouteDeps): Promise<Response> {
  const { now } = deps;
  const { launchId, size } = input;
  const existing = await readLaunch(env, launchId);
  if (existing && (existing.user_id !== userId || existing.kind !== "machine")) return badRequest("That launch id can't be used.");
  // The same launch again answers what it is; a start whose create didn't finish goes on into the create's replay.
  if (existing && !(existing.state === "making" && !existing.instance_id)) return json(recordOf(existing, now), 200);
  const minVersion = await machineLaunchMinVersion(env);
  if (!minVersion) return machineLaunchUnavailable();
  if (!existing) {
    const refusal = await deps.refuseNewLaunch?.();
    if (refusal) return refusal;
  }
  if (!deps.provider) return fail("unavailable", "DAEX Cloud can't make a computer right now. Try again soon.", 503);
  if (!env.CLOUD_LAUNCH_JOIN_KEY?.trim()) {
    reportCloudFailure("cloud.launch_join_key_missing");
    return fail("unavailable", "DAEX Cloud can't make a computer right now. Try again soon.", 503);
  }
  let salt = existing?.join_salt ?? newJoinSalt();
  if (!existing) {
    const facts = { launchId, kind: "machine", sizeId: size.tier, type: size.type, name: input.name, movedFrom: input.moveFromInstanceId ?? null };
    const firstHash = await sha256Hex((await joinCodeOf(env, launchId, salt))!);
    const claimed = await env.DB.prepare(`
      insert into cloud_launches (launch_id, user_id, state, kind, size_id, request_json, join_salt, join_hash, created_at, updated_at, expires_at)
      values (?, ?, 'making', 'machine', ?, ?, ?, ?, ?, ?, ?) on conflict (launch_id) do nothing
    `).bind(launchId, userId, size.tier, JSON.stringify(facts), salt, firstHash, now, now, now + CLOUD_LAUNCH_RECORD_TTL_MS).run();
    if ((claimed.meta?.changes ?? 0) !== 1) {
      // Another start of the same id got in first: answer it, or go on into its create's replay.
      const row = await readLaunch(env, launchId);
      if (!row || row.user_id !== userId || row.kind !== "machine") return badRequest("That launch id can't be used.");
      if (!(row.state === "making" && !row.instance_id)) return json(recordOf(row, now), 200);
      salt = row.join_salt ?? salt;
    }
  }
  const joinCode = (await joinCodeOf(env, launchId, salt))!;
  const joinHash = await sha256Hex(joinCode);
  const joinExpiresAt = now + CLOUD_LAUNCH_JOIN_TTL_MS;
  const outcome = await deps.createComputer(userId, deps.provider, {
    body: {
      name: computerNameOf(input.name),
      type: size.type,
      resources: { cpu: size.cpu, memory: size.memoryGb },
      metadata: {
        ...input.metadata,
        [CLOUD_LAUNCH_METADATA.launchId]: launchId,
        created_by: "ade",
        // The same id as the launch: a repeated start finds the computer it made.
        ade_request_id: launchId,
      },
      publicPorts: [{ port: WAKE_PORT, label: "ADE wake" }],
      channel: launchChannel(await readUpdateTargets(env), input.channel),
      ...(input.moveFromInstanceId ? { moveFromInstanceId: input.moveFromInstanceId } : {}),
    },
    // The version that knows `machine`, installed before the first brain start.
    serverEnv: { [CLOUD_LAUNCH_ENV.launchId]: launchId, [CLOUD_LAUNCH_ENV.join]: joinCode, ADE_MIN_VERSION: minVersion },
    onMade: (instance) => [
      env.DB.prepare(`
        update cloud_launches set instance_id = ?, join_hash = ?, join_expires_at = ?, join_used_at = null, join_rejoins = 0, join_user_code = null,
          state = case when state = 'making' then 'joining' else state end, updated_at = ?
        where launch_id = ?
      `).bind(instance.id, joinHash, joinExpiresAt, now, launchId),
    ],
  });
  if (outcome.kind === "replayed") {
    await env.DB.prepare(`
      update cloud_launches set instance_id = coalesce(instance_id, ?), join_expires_at = coalesce(join_expires_at, ?),
        state = case when state = 'making' then 'joining' else state end, updated_at = ?
      where launch_id = ?
    `).bind(outcome.instance.id, joinExpiresAt, now, launchId).run();
  } else if (outcome.kind !== "made") {
    // Refused (hours, disk, the move's own rules): nothing was made, and the same start may be sent again.
    if (outcome.kind === "refused") {
      await env.DB.prepare("delete from cloud_launches where launch_id = ? and state = 'making' and instance_id is null").bind(launchId).run();
    }
    return createAnswerOf(outcome);
  }
  const after = (await readLaunch(env, launchId))!;
  if (after.state === "cancelled" && after.instance_id) await deleteLaunchComputer(env, deps.provider, after, deps.now, CANCEL_DELETE, { owe: true });
  logCloud("cloud.launch_started", { userId, launchId, instanceId: after.instance_id, launchKind: "machine", replay: outcome.kind === "replayed" });
  return json(recordOf(after, now), outcome.kind === "made" ? 201 : 200);
}

/* ---- A bot's own computer (`kind: "bot"`, DAEX Scouts) ---- */

/**
 * Turns `bot` launches on: the oldest DAEX a bot computer may run (its brain
 * restores the bot from its account copy at boot). Unset (the default), every
 * `bot` launch is refused with `bot_launch_unavailable`, and an app keeps the
 * bot on one of the person's own computers. Set, it is the new computer's
 * `ADE_MIN_VERSION`, as for `machine` launches.
 */
export async function botLaunchMinVersion(env: CloudEnv): Promise<string | null> {
  const value = (await readSetting(env, CLOUD_BOT_LAUNCH_MIN_VERSION_SETTING))?.trim() ?? "";
  return ADE_VERSION.test(value) ? value : null;
}

const botLaunchUnavailable = () =>
  fail(CLOUD_BOT_LAUNCH_UNAVAILABLE_CODE, `A ${BRAND.BOT_NOUN} on ${BRAND.CLOUD_NAME} needs the next ${BRAND.NAME} update. Try again after it ships.`, 409);

/** A launch that may still make or hand over a bot's computer: not ended, not expired. */
const LIVE_BOT_LAUNCH_SQL = `state in ('making', 'joining', 'needs_approval', 'joined', 'waiting_for_sign_in', 'running', 'retrying') and expires_at > ?`;

/** A `bot` launch's facts, kept in its `request_json`. */
function botLaunchFactsOf(row: LaunchRow): CloudBotLaunchFacts | null {
  const raw = parseJsonColumn<Record<string, unknown> | null>(row.request_json, null, { launchId: row.launch_id, column: "request_json" });
  const botId = row.bot_id ?? (typeof raw?.botId === "string" ? raw.botId : null);
  if (!botId) return null;
  return { botId, projectOrigin: typeof raw?.projectOrigin === "string" ? raw.projectOrigin : null };
}

/** The bot's project note as a canonical repository identity (`github.com/owner/name`), or null. */
function botProjectOriginOf(value: unknown): string | null | undefined {
  if (value == null) return null;
  const scope = typeof value === "string" ? accountRepoScopeKey(value.trim().slice(0, 300)) : null;
  return scope ? scope.slice("repo:".length) : undefined;
}

/**
 * What a start for a bot that already has a computer, or a launch on its way,
 * answers: that launch's record. A computer whose launch record expired is
 * answered as a finished launch of its own (its request id), so the app
 * follows the same record shape either way.
 */
async function liveBotLaunchAnswer(env: CloudEnv, userId: string, botId: string, now: number): Promise<Response | null> {
  const computer = await liveBotComputer(env, userId, botId);
  if (computer) {
    const made = await env.DB.prepare("select * from cloud_launches where user_id = ? and instance_id = ? and kind = 'bot' order by created_at desc limit 1")
      .bind(userId, computer.instance_id).first<LaunchRow>();
    if (made && made.expires_at > now && made.state !== "failed" && made.state !== "cancelled") return json(recordOf(made, now), 200);
    const facts = { kind: "bot", botId, projectOrigin: computer.bot_project_origin ?? null };
    return json(recordOf({
      launch_id: computer.request_id ?? computer.instance_id, user_id: userId, state: "done", kind: "bot", size_id: null, auto_size: null,
      project_origin: null, lane_id: null, lane_name: null, request_json: JSON.stringify(facts), instance_id: computer.instance_id,
      join_salt: null, join_hash: null, join_expires_at: null, join_used_at: null, join_rejoins: 0, join_user_code: null, approval_url: null,
      stages_json: null, error: null, session_id: null, sign_in_json: null, bot_id: botId,
      created_at: computer.created_at, updated_at: now, expires_at: now + CLOUD_LAUNCH_RECORD_TTL_MS,
    }, now), 200);
  }
  const live = await env.DB.prepare(`select * from cloud_launches where user_id = ? and bot_id = ? and kind = 'bot' and ${LIVE_BOT_LAUNCH_SQL} order by created_at desc limit 1`)
    .bind(userId, botId, now).first<LaunchRow>();
  return live ? json(recordOf(live, now), 200) : null;
}

/**
 * `POST /cloud/launches` with `kind: "bot"`: a bot's own computer
 * (`CloudBotLaunchRequest`). The `machine` launch's path (one create, join
 * code, records) with the bot's id in the computer's metadata and env. One
 * live computer per bot: a start for a bot that has one, or a launch on its
 * way, answers that launch (200); the claim and the reservation each check it
 * in their own single write, so two starts at once make one computer. The
 * computer counts toward the plan's computer limit like any other.
 */
async function handleBotStart(env: CloudEnv, userId: string, body: Record<string, unknown>, deps: LaunchRouteDeps): Promise<Response> {
  const { now } = deps;
  const launchId = typeof body.launchId === "string" ? body.launchId.trim().toLowerCase() : "";
  if (!UUID.test(launchId)) return badRequest("A launch needs a launch id (a UUID).");
  const bot = body.bot && typeof body.bot === "object" ? body.bot as Record<string, unknown> : null;
  const botId = typeof bot?.botId === "string" ? bot.botId : "";
  if (!isBotId(botId)) return badRequest(`A ${BRAND.BOT_NOUN}'s computer needs its id.`);
  const projectOrigin = botProjectOriginOf(bot?.projectOrigin);
  if (projectOrigin === undefined) return badRequest("That project isn't a repository DAEX can read.");
  if (bot?.name != null && !shortString(bot.name, 60)) return badRequest("That name isn't valid.");
  const name = shortString(bot?.name, 60) ?? BRAND.BOT_NOUN;
  const size = body.sizeId == null ? cloudSizeForTier("small") : cloudSizeForTier(body.sizeId);
  if (!size || size.type === "mac") return badRequest("That size isn't one DAEX Cloud offers.");
  const madeBy = body.madeBy && typeof body.madeBy === "object" ? body.madeBy as Record<string, unknown> : null;
  if (madeBy && madeBy.kind !== "person" && !(madeBy.kind === "bot" && isBotId(madeBy.botId))) return badRequest("That launch can't be used.");
  const madeByBot = madeBy?.kind === "bot" ? madeBy.botId as string : null;

  const existing = await readLaunch(env, launchId);
  if (existing && (existing.user_id !== userId || existing.kind !== "bot" || botLaunchFactsOf(existing)?.botId !== botId)) return badRequest("That launch id can't be used.");
  // The same launch again answers what it is; a start whose create didn't finish goes on into the create's replay.
  if (existing && !(existing.state === "making" && !existing.instance_id)) return json(recordOf(existing, now), 200);
  const minVersion = await botLaunchMinVersion(env);
  if (!minVersion) return botLaunchUnavailable();
  if (!existing) {
    // One computer per bot: its computer, or the launch making it, is the answer.
    const live = await liveBotLaunchAnswer(env, userId, botId, now);
    if (live) return live;
    const refusal = await deps.refuseNewLaunch?.();
    if (refusal) return refusal;
  }
  if (!deps.provider) return fail("unavailable", "DAEX Cloud can't make a computer right now. Try again soon.", 503);
  if (!env.CLOUD_LAUNCH_JOIN_KEY?.trim()) {
    reportCloudFailure("cloud.launch_join_key_missing");
    return fail("unavailable", "DAEX Cloud can't make a computer right now. Try again soon.", 503);
  }
  let salt = existing?.join_salt ?? newJoinSalt();
  if (!existing) {
    const facts = { launchId, kind: "bot", botId, projectOrigin, sizeId: size.tier, type: size.type, name, madeBy: madeByBot ? { kind: "bot", botId: madeByBot } : { kind: "person" } };
    const firstHash = await sha256Hex((await joinCodeOf(env, launchId, salt))!);
    // One write: claimed only while no other live launch is this bot's.
    const claimed = await env.DB.prepare(`
      insert into cloud_launches (launch_id, user_id, state, kind, size_id, request_json, join_salt, join_hash, bot_id, created_at, updated_at, expires_at)
      select ?, ?, 'making', 'bot', ?, ?, ?, ?, ?, ?, ?, ?
      where not exists (select 1 from cloud_launches where user_id = ? and bot_id = ? and kind = 'bot' and ${LIVE_BOT_LAUNCH_SQL})
      on conflict (launch_id) do nothing
    `).bind(
      launchId, userId, size.tier, JSON.stringify(facts), salt, firstHash, botId, now, now, now + CLOUD_LAUNCH_RECORD_TTL_MS,
      userId, botId, now,
    ).run();
    if ((claimed.meta?.changes ?? 0) !== 1) {
      const row = await readLaunch(env, launchId);
      if (!row) return await liveBotLaunchAnswer(env, userId, botId, now) ?? fail("computer_busy", BOT_COMPUTER_BUSY_MESSAGE, 409);
      // Another start of the same id got in first: answer it, or go on into its create's replay.
      if (row.user_id !== userId || row.kind !== "bot" || botLaunchFactsOf(row)?.botId !== botId) return badRequest("That launch id can't be used.");
      if (!(row.state === "making" && !row.instance_id)) return json(recordOf(row, now), 200);
      salt = row.join_salt ?? salt;
    }
  }
  const joinCode = (await joinCodeOf(env, launchId, salt))!;
  const joinHash = await sha256Hex(joinCode);
  const joinExpiresAt = now + CLOUD_LAUNCH_JOIN_TTL_MS;
  const outcome = await deps.createComputer(userId, deps.provider, {
    body: {
      name: computerNameOf(`${name} · ${BRAND.BOTS_NAME}`),
      type: size.type,
      resources: { cpu: size.cpu, memory: size.memoryGb },
      metadata: {
        [CLOUD_LAUNCH_METADATA.launchId]: launchId,
        created_by: "ade",
        // A bot making a bot is an agent's computer (never priced for a person's message).
        ...(madeByBot ? { ade_made_by_agent: "bot" } : {}),
        // The same id as the launch: a repeated start finds the computer it made.
        ade_request_id: launchId,
      },
      publicPorts: [{ port: WAKE_PORT, label: "ADE wake" }],
      channel: launchChannel(await readUpdateTargets(env), readUpdateChannel(body.channel)),
    },
    serverEnv: { [CLOUD_LAUNCH_ENV.launchId]: launchId, [CLOUD_LAUNCH_ENV.join]: joinCode, ADE_MIN_VERSION: minVersion, [CLOUD_BOT_HOME_ENV]: botId },
    // The one way a computer becomes a bot's home: the server writes its metadata (`CLOUD_BOT_METADATA`).
    bot: { botId, projectOrigin: projectOrigin ?? null },
    onMade: (instance) => [
      env.DB.prepare(`
        update cloud_launches set instance_id = ?, join_hash = ?, join_expires_at = ?, join_used_at = null, join_rejoins = 0, join_user_code = null,
          state = case when state = 'making' then 'joining' else state end, updated_at = ?
        where launch_id = ?
      `).bind(instance.id, joinHash, joinExpiresAt, now, launchId),
    ],
  });
  if (outcome.kind === "replayed") {
    await env.DB.prepare(`
      update cloud_launches set instance_id = coalesce(instance_id, ?), join_expires_at = coalesce(join_expires_at, ?),
        state = case when state = 'making' then 'joining' else state end, updated_at = ?
      where launch_id = ?
    `).bind(outcome.instance.id, joinExpiresAt, now, launchId).run();
  } else if (outcome.kind !== "made") {
    if (outcome.kind === "refused") {
      await env.DB.prepare("delete from cloud_launches where launch_id = ? and state = 'making' and instance_id is null").bind(launchId).run();
      // Another start's computer got the bot first (the reservation's own check): that one is the answer.
      const code = await outcome.response.clone().json().then((answer) => (answer as { error?: { code?: unknown } }).error?.code).catch(() => null);
      if (code === CLOUD_BOT_HAS_COMPUTER_CODE) return await liveBotLaunchAnswer(env, userId, botId, now) ?? fail("computer_busy", BOT_COMPUTER_BUSY_MESSAGE, 409);
    }
    return createAnswerOf(outcome);
  }
  const after = (await readLaunch(env, launchId))!;
  if (after.state === "cancelled" && after.instance_id) await deleteLaunchComputer(env, deps.provider, after, deps.now, CANCEL_DELETE, { owe: true });
  logCloud("cloud.launch_started", { userId, launchId, instanceId: after.instance_id, launchKind: "bot", replay: outcome.kind === "replayed" });
  return json(recordOf(after, now), outcome.kind === "made" ? 201 : 200);
}

/** A bot's computer is still being made by a start whose launch record isn't readable yet. */
const BOT_COMPUTER_BUSY_MESSAGE = `This ${BRAND.BOT_NOUN}'s computer is being made. Try again in a minute.`;

/* ---- A server copy's sign-in (`copies.ts`) ---- */

/**
 * A server copy's fork joins as a `machine` launch's computer does, with the
 * same code rules (single use, 30 minutes, only its hash kept, bound to the
 * fork's instance id), but the provider's fork takes no env. So the launch
 * row is made before the fork (its id goes in the fork's metadata), bound to
 * the fork once it is made (`bindCopyLaunchStatement`), and its 30 minutes
 * start only when the server hands the fork its code (`openCopyLaunchJoin`).
 * Until then a join finds no window open. False when the launch id is
 * another account's or another kind's, or the join key isn't set.
 */
export async function prepareCopyLaunch(
  env: CloudEnv,
  userId: string,
  launchId: string,
  facts: { sizeId: CloudTierId | null; type: "default" | "vm"; name: string; copiedFrom: string },
  now: number,
): Promise<boolean> {
  const existing = await readLaunch(env, launchId);
  if (existing) return existing.user_id === userId && existing.kind === "machine";
  const salt = newJoinSalt();
  const code = await joinCodeOf(env, launchId, salt);
  if (!code) {
    reportCloudFailure("cloud.launch_join_key_missing");
    return false;
  }
  const request = { launchId, kind: "machine", sizeId: facts.sizeId, type: facts.type, name: facts.name, movedFrom: null, copiedFrom: facts.copiedFrom };
  await env.DB.prepare(`
    insert into cloud_launches (launch_id, user_id, state, kind, size_id, request_json, join_salt, join_hash, created_at, updated_at, expires_at)
    values (?, ?, 'making', 'machine', ?, ?, ?, ?, ?, ?, ?) on conflict (launch_id) do nothing
  `).bind(launchId, userId, facts.sizeId, JSON.stringify(request), salt, await sha256Hex(code), now, now, now + CLOUD_LAUNCH_RECORD_TTL_MS).run();
  const row = await readLaunch(env, launchId);
  return row?.user_id === userId && row.kind === "machine";
}

/** Binds a copy's launch to its fork, in the batch that adopts the fork (a launch already bound keeps its computer). */
export function bindCopyLaunchStatement(env: CloudEnv, launchId: string, instanceId: string, now: number): D1PreparedStatement {
  return env.DB.prepare("update cloud_launches set instance_id = ?, updated_at = ? where launch_id = ? and instance_id is null").bind(instanceId, now, launchId);
}

/**
 * Whether the join would still take this launch's code from its computer:
 * never used, or used by a sign-in nobody approved yet with rejoins left
 * (the join's own rule for a brain that restarted mid-sign-in).
 */
export async function launchCodeStillJoins(env: CloudEnv, launch: Pick<LaunchRow, "join_used_at" | "join_rejoins" | "join_user_code">): Promise<boolean> {
  if (launch.join_used_at == null) return true;
  return launch.join_rejoins < MAX_REJOINS && !(await signInApproved(env, launch.join_user_code));
}

/**
 * Opens a copy's join for its fork and works its code out again from the
 * kept salt (the code itself is never stored), for the one exec that hands
 * it over. The window opens once: handing the code again (a brain that lost
 * it) keeps the first 30 minutes. `signed_in` once the fork reported its
 * launch done; `closed` for a launch that ended or names another computer.
 */
export async function openCopyLaunchJoin(
  env: CloudEnv,
  launchId: string,
  instanceId: string,
  now: number,
): Promise<{ kind: "code"; code: string } | { kind: "signed_in" } | { kind: "closed" }> {
  const row = await readLaunch(env, launchId);
  if (!row || (row.instance_id != null && row.instance_id !== instanceId)) return { kind: "closed" };
  if (row.state === "done") return { kind: "signed_in" };
  const opened = await env.DB.prepare(`
    update cloud_launches set instance_id = coalesce(instance_id, ?), state = case when state = 'making' then 'joining' else state end,
      join_expires_at = coalesce(join_expires_at, ?), updated_at = ?
    where launch_id = ? and coalesce(instance_id, ?) = ? and state in ('making', 'joining', 'needs_approval')
  `).bind(instanceId, now + CLOUD_LAUNCH_JOIN_TTL_MS, now, launchId, instanceId, instanceId).run();
  const code = row.join_salt ? await joinCodeOf(env, launchId, row.join_salt) : null;
  if ((opened.meta?.changes ?? 0) !== 1 || !code) return { kind: "closed" };
  return { kind: "code", code };
}

/* ---- Stages ---- */

function parseStages(value: unknown): CloudLaunchStage[] | null {
  if (value === undefined) return null;
  if (!Array.isArray(value) || value.length > CLOUD_LAUNCH_MAX_STAGES) return null;
  const out: CloudLaunchStage[] = [];
  for (const entry of value) {
    const record = entry && typeof entry === "object" ? entry as Record<string, unknown> : null;
    const id = typeof record?.id === "string" && STAGE_ID.test(record.id) ? record.id : null;
    const status = typeof record?.status === "string" && STAGE_STATUSES.has(record.status as CloudLaunchStageStatus) ? record.status as CloudLaunchStageStatus : null;
    if (!id || !status) return null;
    out.push({ id, status, detail: clippedText(record?.detail, 300), error: clippedText(record?.error, 300) });
  }
  return out;
}

const COMPUTER_STATES: ReadonlySet<string> = new Set(["joined", "waiting_for_sign_in", "running", "done", "failed"]);
const SIGN_IN_KINDS: ReadonlySet<string> = new Set(CLOUD_REMOTE_SIGN_IN_KINDS);

/** The sign-in a waiting launch names, as the computer sent it: links and codes only, each checked. */
export function parseSignIn(value: unknown): CloudLaunchSignIn | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const record = typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
  const row = cloudRemoteSignInOf(record?.provider);
  if (!record || !row) return undefined;
  const kind = typeof record.kind === "string" && SIGN_IN_KINDS.has(record.kind) ? record.kind as CloudLaunchSignIn["kind"] : row.remoteSignIn;
  const url = typeof record.url === "string" && record.url.length <= 2_000 && /^https:\/\/[^\s]+$/i.test(record.url.trim()) ? record.url.trim() : null;
  const jobId = typeof record.jobId === "string" && /^[A-Za-z0-9_-]{8,80}$/.test(record.jobId) ? record.jobId : null;
  return {
    provider: row.provider,
    label: row.label,
    kind,
    jobId,
    url,
    userCode: shortString(record.userCode, 64),
    needsPastedCode: record.needsPastedCode === true,
    signInId: kind === "api_key" ? row.accountSignIn : shortString(record.signInId, 40),
    reason: clippedText(record.reason, 300),
    // A newer computer names when its wait ends; it also means its brain reports its terminals (`signInWait.ts`).
    ...(typeof record.expiresAt === "number" && Number.isFinite(record.expiresAt) && record.expiresAt > 0 ? { expiresAt: Math.round(record.expiresAt) } : {}),
  };
}

async function handleStages(request: Request, env: CloudEnv, row: LaunchRow, now: number, deps: Pick<LaunchRouteDeps, "waitUntil"> = {}): Promise<Response> {
  const body = await readJson(request);
  if (!body) return badRequest(UNREADABLE_REQUEST_MESSAGE);
  if (row.state === "cancelled" || row.state === "draft" || row.state === "retrying" || !row.instance_id) return fail("launch_closed", "This launch isn't running.", 409);
  let state = body.state === undefined ? null : typeof body.state === "string" && COMPUTER_STATES.has(body.state) ? body.state : undefined;
  const stages = parseStages(body.stages);
  const signIn = parseSignIn(body.signIn);
  if (state === undefined || (body.stages !== undefined && !stages) || signIn === undefined && body.signIn !== undefined) return badRequest(UNREADABLE_REQUEST_MESSAGE);
  // A launch waits on a sign-in only while it names one; any other state clears it.
  if (state === "waiting_for_sign_in" && !signIn) return badRequest("A launch waiting for a sign-in names the sign-in.");
  // A brain that restarts mid-wait reports its setup again ("joined", whatever its setup stages say)
  // ahead of its new wait (`runCloudBootLaunch` in cloudBootLaunch.ts): the same wait, not its end. The
  // launch stays waiting with its stored step, and nothing of an end runs (no charge of the wait, no
  // "signed in"). Only a finished sign-in (its stage done) or the state "running", "done" or "failed"
  // (a provider already signed in, a move to a free model, the chat started or the setup failed) ends it.
  const restartedWait = row.state === "waiting_for_sign_in" && state === "joined"
    && !(stages ?? []).some((stage) => (stage.id === SIGN_IN_STAGE_ID || stage.id === AGENT_STAGE) && stage.status !== "pending");
  if (restartedWait) state = null;
  // One wait per try: the restarted brain's new wait starts its own clock again, but the end
  // already stored holds (a finished sign-in, a cancel, a failure or a Retry clears it). The step's charge and its sweep read this end.
  const storedEnd = state === "waiting_for_sign_in" ? signInOfRow(row)?.expiresAt : undefined;
  if (signIn && typeof storedEnd === "number" && Number.isFinite(storedEnd) && (typeof signIn.expiresAt !== "number" || signIn.expiresAt > storedEnd)) signIn.expiresAt = storedEnd;
  const signInJson = state === "waiting_for_sign_in" ? JSON.stringify(signIn) : null;
  // A finished launch stays finished: a report that left the computer before the last one can land after it.
  if (row.state === "done" && state !== "done") return fail("launch_closed", "This launch already finished.", 409);
  // A launch the server ended (no join, no sign-in) is having its computer deleted: a late report doesn't revive it.
  if (row.state === "failed" && serverEnded(row.error) && state !== "failed") return fail("launch_closed", "This launch isn't running.", 409);
  const sessionId = body.sessionId === undefined ? undefined : shortString(body.sessionId, 120);
  const reported = body.error === undefined ? undefined : clippedText(body.error, 400);
  // A released computer reports the sign-in timeout in its earlier words: stored in the current ones.
  const error = isSignInNeverFinished(reported) ? SIGN_IN_NEVER_FINISHED : reported;
  const written = await env.DB.prepare(`
    update cloud_launches set
      state = coalesce(?, state),
      stages_json = coalesce(?, stages_json),
      session_id = case when ? then ? else session_id end,
      error = case when ? then ? else error end,
      approval_url = case when ? is not null then null else approval_url end,
      sign_in_json = case when ? is not null then ? else sign_in_json end,
      updated_at = ?
    where launch_id = ? and instance_id = ? and state not in ('cancelled', 'retrying') and (state <> 'done' or ? = 'done')
      and (state <> 'failed' or (coalesce(error, '') not in (?, ?, ?, ?, ?) and coalesce(error, '') not in (select value from json_each(?))
        and instr(coalesce(error, ''), ?) <> 1) or ? = 'failed')
  `).bind(
    state, stages ? JSON.stringify(stages) : null,
    sessionId !== undefined ? 1 : 0, sessionId ?? null,
    error !== undefined ? 1 : 0, error ?? null,
    state,
    state, signInJson,
    now, row.launch_id, row.instance_id, state,
    JOIN_NEVER_FINISHED, SIGN_IN_NEVER_FINISHED, LEGACY_CLOUD_LAUNCH_SIGN_IN_TIMED_OUT, LAUNCH_COMPUTER_DELETED, LEGACY_LAUNCH_COMPUTER_DELETED,
    JSON.stringify(STOPPED_ENDINGS), CLOUD_LAUNCH_OUT_OF_CREDITS, state,
  ).run();
  // Only the computer this report was checked against, and never into a Retry
  // that claimed the launch since this request read it.
  if ((written.meta?.changes ?? 0) !== 1) return fail("launch_closed", "This launch isn't running.", 409);
  // The chat exists: the computer started it with the first message.
  if (sessionId) {
    await env.DB.batch([
      firstMessageDeliveredStatement(env, row.launch_id, sessionId, now),
      // A chat's message this launch carries reads delivered, even after an earlier try marked it failed.
      chatMessagesDeliveredStatement(env, row.launch_id, now),
    ]);
    // The follow-ups queued on the launch join the new chat's queue, so the chat shows a failed one.
    try {
      await carryLaunchMessagesToChat(env, row, sessionId, now);
    } catch (error) {
      // The report itself stands: only the chat's view of the follow-ups is missing.
      reportCloudFailure("cloud.launch_messages_carry_failed", { userId: row.user_id, launchId: row.launch_id, error: error instanceof Error ? error.name : "unknown" });
    }
  }
  // The computer gave up on the sign-in itself: its queued messages fail as with the server's
  // own timeout, and the minute cron deletes the computer (`failUnjoinedLaunches`).
  if (state === "failed" && error === SIGN_IN_NEVER_FINISHED) {
    await failQueuedMessagesStatement(env, row.launch_id, SIGN_IN_NEVER_FINISHED, now).run();
    noteSignInStep(env, deps, row, "timed_out", "computer", now);
  }
  // The sign-in step (`signInWait.ts`): its wait is free time on the computer from the first report;
  // once it ends signed in (the chat starts, on its provider or a free model) the wait is charged.
  if (state === "waiting_for_sign_in" && row.state !== "waiting_for_sign_in") {
    noteSignInStep(env, deps, row, "shown", "computer", now);
  }
  if (state === "waiting_for_sign_in" && signIn?.expiresAt != null && row.sign_in_free_opened_at == null && row.instance_id) {
    await openSignInFreeWait(env, row, await ownedComputer(env, row.user_id, row.instance_id), now, signIn.expiresAt);
  }
  // The sign-in finished: the wait is charged. Any later report of a chat on its way tries a charge
  // that failed again (`sign_in_charged_at` still empty); a charged one is never charged twice.
  if ((state === "joined" || state === "running" || state === "done") && row.sign_in_free_at != null && row.sign_in_charged_at == null) {
    await chargeSignInWait(env, row, now);
  }
  if (row.state === "waiting_for_sign_in" && (state === "joined" || state === "running" || state === "done")) {
    noteSignInStep(env, deps, row, "signed_in", "computer", now);
  }
  return json(recordOf((await readLaunch(env, row.launch_id))!, now));
}

/* ---- Cancel ---- */

const CANCEL_DELETE = { who: "launch_cancel", reason: "launch_cancelled" };

/**
 * Whether `computer` is still the launch's own: every launch tags the computer
 * it makes with its id (`ade_request_id`), and only a keep (a cancel's, a
 * Retry's) clears it. A launch's delete, its owed delete and the cancel sweep
 * never touch any other computer (the `leftByCancel` select holds the same
 * condition in SQL).
 */
const launchOwnsComputer = (computer: Pick<ComputerRow, "request_id">, launchId: string): boolean =>
  computer.request_id != null && computer.request_id === launchId;

/**
 * `owe`: the delete of a cancel (the person's confirm, or a computer nobody
 * used). A provider failure doesn't throw then: the computer owes its delete
 * (`markDeleteOwed`), the sweep tries it every tick (`deleteOwedComputers`),
 * and the answer says `owed`. Every other caller gets the failure thrown.
 */
async function deleteLaunchComputer(
  env: CloudEnv,
  provider: CloudProvider,
  row: LaunchRow,
  now: number,
  why: { who: string; reason: string } = CANCEL_DELETE,
  { owe = false }: { owe?: boolean } = {},
): Promise<"deleted" | "owed" | "none" | "not_its"> {
  if (!row.instance_id) return "none";
  const computer = await ownedComputer(env, row.user_id, row.instance_id);
  if (!computer) return "none";
  // A computer a keep gave to the person (a Retry stopped after its keep, a cancel that landed mid-Retry) stays.
  if (!launchOwnsComputer(computer, row.launch_id)) {
    logCloud("cloud.launch_delete_refused_kept", { launchId: row.launch_id, instanceId: computer.instance_id, reason: why.reason });
    return "not_its";
  }
  const laneMarked = await markContinuedLaneKept(env, row, computer);
  try {
    await deleteComputer(env, provider, computer, why, now);
    return "deleted";
  } catch (error) {
    // A Mac whose drive NoMac still saves can't be deleted yet: it is marked, holds no place and meters
    // nothing (its stop came first), and the launch sweep deletes it and its drive after the save.
    // One whose stop failed may still run: a failure like any other (owed: the sweep stops it and tries again).
    if (isMacRow(computer) && error instanceof CloudProviderError && error.code === TRY_AGAIN_CODE
      && await macStoppedForDelete(env, computer.instance_id)) {
      await markMacDeleteAfterSave(env, { instance_id: computer.instance_id, user_id: row.user_id }, why, now);
      logCloud("cloud.mac_delete_after_save", { launchId: row.launch_id, instanceId: computer.instance_id, reason: why.reason });
      // Gone for the person already, as a deleted one is.
      return "deleted";
    }
    if (!owe) {
      // The computer stays: its lane is not kept for it (a later delete of it marks again).
      if (laneMarked) await unmarkKeepLaneStatement(env, computer.instance_id).run();
      throw error;
    }
    await markDeleteOwed(env, provider, row, computer, why, now, error);
    return "owed";
  }
}

/**
 * A continue launch's computer, about to be deleted by the launch (its cancel, a Retry, a join or sign-in that
 * never finished, the failed-continue sweep): it took the lane from the lanes without a computer (its adoption
 * ended that row, `adoptionStatements`) but never got the lane's chat. Marked to keep the lane again, so the
 * delete's close writes the lane's row back (`keepLaneStatement`, in the same batch as the close) with the branch
 * and shape the next continue starts from. Written before the provider's delete, as every keep is, so a close
 * after a crash keeps it too. True when it marked.
 */
async function markContinuedLaneKept(env: CloudEnv, row: LaunchRow, computer: ComputerRow): Promise<boolean> {
  if (!row.continue_chat_id || !row.lane_id) return false;
  const facts = {
    laneId: computer.lane_id ?? row.lane_id,
    laneName: computer.lane_name ?? row.lane_name,
    projectOrigin: computer.lane_project_origin ?? row.project_origin,
    branch: computer.lane_branch ?? continuedBranchOf(row),
  };
  if (!facts.laneId || !facts.laneName) return false;
  await markKeepLaneStatement(env, computer, facts, "freed").run();
  return true;
}

/** How long an owed delete's free time may run before the meter would start again: never in practice (it is reported long before). */
const DELETE_OWED_FREE_MS = 365 * 86_400_000;
/** Failed tries after which an owed delete is reported, then every `DELETE_OWED_REPORT_EVERY` more (one try a tick, a minute). */
const DELETE_OWED_REPORT_AFTER = 10;
const DELETE_OWED_REPORT_EVERY = 60;

type DeleteOwed = { who: string; reason: string; owed: true; launchId: string; tries: number; code: string; triedAt: number };

const providerCodeOf = (error: unknown): string => error instanceof CloudProviderError ? error.code : error instanceof Error ? error.name : "unknown";

/**
 * A cancel's delete the provider refused. The computer is gone for the person
 * from now (it holds no place and reads as deleted, as a Mac waiting on its
 * save does: `mac_delete_after_save_at` holds both kinds), it charges nothing
 * from the delete's moment (`deleteOwedMeterStatements`), and a stop is
 * tried so it doesn't run while it waits. The sweep tries the delete again.
 */
async function markDeleteOwed(env: CloudEnv, provider: CloudProvider, row: LaunchRow, computer: ComputerRow, why: { who: string; reason: string }, now: number, error: unknown): Promise<void> {
  const code = providerCodeOf(error);
  const owed: DeleteOwed = { ...why, owed: true, launchId: row.launch_id, tries: 1, code, triedAt: now };
  const fresh = computer.mac_delete_after_save_at == null;
  await env.DB.batch([
    // Only one not marked yet starts its free time: a cancel sent again finds it marked.
    ...(fresh ? deleteOwedMeterStatements(env, computer, now, now + DELETE_OWED_FREE_MS) : []),
    env.DB.prepare(`
      update cloud_computers set mac_delete_after_save_at = coalesce(mac_delete_after_save_at, ?), mac_delete_after_save_json = coalesce(mac_delete_after_save_json, ?)
      where instance_id = ? and user_id = ? and deleted_at is null
    `).bind(now, JSON.stringify(owed), computer.instance_id, row.user_id),
  ]);
  logCloud("cloud.delete_owed", { launchId: row.launch_id, instanceId: computer.instance_id, reason: why.reason, code, fresh });
  await stopOwedComputer(env, provider, computer, now);
}

const DELETE_OWED_STOP_REASON = "delete_owed";

/**
 * The server's own stop of a computer whose delete is owed, written as such:
 * its status and a `stop` power row with reason `delete_owed` (a Mac's stop
 * writes its own, with the same reason), never left for the tick to log as a
 * stop it saw (`seen_by_tick`). A stop that fails changes nothing: the
 * computer charges nothing either way, and the next tick tries again.
 */
async function stopOwedComputer(env: CloudEnv, provider: CloudProvider, computer: ComputerRow, now: number): Promise<void> {
  if (!isMeteredStatus(computer.status)) return;
  try {
    const status = await provider.stopInstance(computer.instance_id, DELETE_OWED_STOP_REASON);
    if (isMacRow(computer)) return;
    const statements = statusChangeStatements(env, computer, status, now, DELETE_OWED_STOP_REASON);
    if (statements.length) await env.DB.batch(statements);
  } catch (error) {
    logCloud("cloud.delete_owed_stop_failed", { instanceId: computer.instance_id, code: providerCodeOf(error) });
  }
}

/**
 * Whether an owed delete still may go: its launch is still cancelled and was
 * never a keep, and the computer is still that launch's (a cancel's or a
 * Retry's keep clears `request_id`).
 */
async function deleteStillOwed(env: CloudEnv, computer: ComputerRow, owed: DeleteOwed): Promise<boolean> {
  if (!launchOwnsComputer(computer, owed.launchId)) return false;
  const launch = await env.DB.prepare(`
    select 1 as owed from cloud_launches where launch_id = ? and user_id = ? and state = 'cancelled' and coalesce(error, '') <> ?
  `).bind(owed.launchId, computer.user_id, CLOUD_LAUNCH_CANCELLED_COMPUTER_KEPT).first<{ owed: number }>();
  return launch != null;
}

/** An owed delete that may not go any more: the computer is the person's again, and its meter runs from now. */
async function dropDeleteOwed(env: CloudEnv, computer: ComputerRow, now: number): Promise<void> {
  const statements: D1PreparedStatement[] = [];
  if (computer.awake_since != null && computer.awake_since > now && computer.free_wake_started_at != null) {
    const guard = statusGuard(computer);
    statements.push(
      ...freeWakeStatements(env, computer, now, guard),
      env.DB.prepare(`update cloud_computers set awake_since = ?, free_wake_started_at = null, free_wake_until = null where instance_id = ? and ${guard.sql}`)
        .bind(now, computer.instance_id, ...guard.binds),
    );
  }
  statements.push(env.DB.prepare(`
    update cloud_computers set mac_delete_after_save_at = null, mac_delete_after_save_json = null where instance_id = ? and mac_delete_after_save_at = ?
  `).bind(computer.instance_id, computer.mac_delete_after_save_at));
  await env.DB.batch(statements);
  reportCloudFailure("cloud.delete_owed_dropped", { instanceId: computer.instance_id, requestId: computer.request_id });
}

const MAC_SAVE_STUCK_MS = 60 * 60_000;

/**
 * The computers whose launch delete waits: Macs a launch's delete marked
 * while their drive saved, and cancels' deletes the provider refused (owed).
 * Each is deleted now, with the reason its launch gave. A Mac still saving
 * refuses again and stays marked for the next tick; an owed one counts the
 * try, is stopped while awake, and is reported after `DELETE_OWED_REPORT_AFTER`.
 */
async function deleteOwedComputers(env: CloudEnv, provider: CloudProvider, now: number): Promise<void> {
  // Each kind has its own share of the tick, and owed deletes go in the order of their last try: deletes the
  // provider refuses for hours can't hide newer ones, or the Macs waiting on a save.
  const owedSql = "case when json_valid(mac_delete_after_save_json) then json_extract(mac_delete_after_save_json, '$.owed') end";
  const markSql = (path: string) => `case when json_valid(mac_delete_after_save_json) then json_extract(mac_delete_after_save_json, '${path}') end`;
  // A Mac NoMac refused outright waits `MAC_DELETE_REFUSED_RETRY_MS` between tries; deleted Macs whose after-steps failed are retried.
  await finishAfterSteps(env, now, markSql);
  const [macs, owedRows] = await Promise.all([
    env.DB.prepare(`
      select * from cloud_computers where mac_delete_after_save_at is not null and deleted_at is null and coalesce(${owedSql}, 0) <> 1
        and coalesce(${markSql("$.refusedAt")}, 0) <= ?
      order by mac_delete_after_save_at limit ?
    `).bind(now - MAC_DELETE_REFUSED_RETRY_MS, UNJOINED_PER_TICK).all<ComputerRow>(),
    env.DB.prepare(`
      select * from cloud_computers where mac_delete_after_save_at is not null and deleted_at is null and coalesce(${owedSql}, 0) = 1
      order by coalesce(json_extract(mac_delete_after_save_json, '$.triedAt'), mac_delete_after_save_at) limit ?
    `).bind(UNJOINED_PER_TICK).all<ComputerRow>(),
  ]);
  for (const computer of [...(macs.results ?? []), ...(owedRows.results ?? [])]) {
    const why = parseJsonColumn<{ who?: unknown; reason?: unknown; owed?: unknown; launchId?: unknown; tries?: unknown; after?: unknown; refusedTries?: unknown; stuckReported?: unknown } | null>(computer.mac_delete_after_save_json ?? null, null, { launchId: computer.request_id ?? computer.instance_id, column: "mac_delete_after_save_json" });
    // A person's (or an agent's) own delete of a Mac (`handleDelete`): what it runs after the delete runs here, once.
    const after = why?.after && typeof why.after === "object" ? why.after as AfterSteps : null;
    const args = {
      who: typeof why?.who === "string" ? why.who : after || why?.who === null ? null : "launch_cancel",
      reason: typeof why?.reason === "string" ? why.reason : "launch_cancelled",
    };
    const owed: DeleteOwed | null = why?.owed === true && typeof why.launchId === "string"
      ? { ...args, who: args.who ?? "launch_cancel", owed: true, launchId: why.launchId, tries: typeof why.tries === "number" ? why.tries : 1, code: "", triedAt: now }
      : null;
    if (owed && !await deleteStillOwed(env, computer, owed)) {
      await dropDeleteOwed(env, computer, now).catch((error: unknown) => {
        reportCloudFailure("cloud.delete_owed_drop_failed", { instanceId: computer.instance_id, code: providerCodeOf(error) });
      });
      continue;
    }
    try {
      await deleteComputer(env, provider, computer, args, now);
      if (owed) logCloud("cloud.delete_owed_done", { launchId: owed.launchId, instanceId: computer.instance_id, tries: owed.tries + 1 });
      if (after) await runAfterSteps(env, computer, after, now, why?.reason);
    } catch (error) {
      if (owed) {
        const tries = owed.tries + 1;
        const code = providerCodeOf(error);
        await env.DB.prepare("update cloud_computers set mac_delete_after_save_json = ? where instance_id = ? and deleted_at is null and mac_delete_after_save_at = ?")
          .bind(JSON.stringify({ ...owed, tries, code, triedAt: now }), computer.instance_id, computer.mac_delete_after_save_at).run();
        logCloud("cloud.delete_owed_try_failed", { launchId: owed.launchId, instanceId: computer.instance_id, tries, code });
        if (tries === DELETE_OWED_REPORT_AFTER || (tries > DELETE_OWED_REPORT_AFTER && (tries - DELETE_OWED_REPORT_AFTER) % DELETE_OWED_REPORT_EVERY === 0)) {
          reportCloudFailure("cloud.delete_owed_stuck", { launchId: owed.launchId, instanceId: computer.instance_id, tries, code });
        }
        await stopOwedComputer(env, provider, computer, now);
        continue;
      }
      if (error instanceof CloudProviderError && error.code === TRY_AGAIN_CODE) {
        // A save takes minutes; one NoMac still refuses after an hour is a drive DAEX pays for and nobody uses.
        // Reported once a Mac; it is tried every tick still.
        if (now - (computer.mac_delete_after_save_at ?? now) > MAC_SAVE_STUCK_MS && why?.stuckReported !== true) {
          reportCloudFailure("cloud.mac_delete_after_save_stuck", { instanceId: computer.instance_id });
          await setMarkFacts(env, computer, { stuckReported: true });
        }
        continue;
      }
      if (error instanceof CloudProviderError && error.code === MAC_DELETE_FAILED_CODE) {
        // NoMac refused it outright: tried again `MAC_DELETE_REFUSED_RETRY_MS` later, reported on the first refusal
        // only. The mark keeps the count and the time (`refusedTries`, `refusedAt`), for the owner's look.
        const refusedTries = (typeof why?.refusedTries === "number" ? why.refusedTries : 0) + 1;
        await setMarkFacts(env, computer, { refusedTries, refusedAt: now });
        if (refusedTries === 1) reportCloudFailure("cloud.mac_delete_after_save_refused", { instanceId: computer.instance_id }, "cloud-mac");
        continue;
      }
      reportCloudFailure("cloud.mac_delete_after_save_failed", { instanceId: computer.instance_id, code: error instanceof CloudProviderError ? error.code : "unknown" });
    }
  }
}

/** How long a Mac NoMac refused to delete outright waits before the sweep tries it again. */
const MAC_DELETE_REFUSED_RETRY_MS = 60 * 60_000;
/** Failed tries of a deleted Mac's after-steps between reports (one a tick, after the first). */
const AFTER_STEPS_REPORT_EVERY = 60;

/** A person's delete's after-steps, as its mark keeps them (`MacDeleteAfterSave.after`), read loosely. */
type AfterSteps = { personDeletedLane?: unknown; laneId?: unknown; machineKey?: unknown; keepChats?: unknown; keepBackups?: unknown; botDeleted?: unknown };

/**
 * Records a retry mark on an already-closed computer row (`deleted_at is not null`)
 * when `afterComputerDeleted` did not finish (for example a transient D1 or R2
 * error deleting saved chats or `@` menus), so `finishAfterSteps` retries it on
 * later cron ticks without re-invoking the provider's delete.
 */
export async function scheduleAfterDeleteRetry(
  env: CloudEnv,
  computer: Pick<ComputerRow, "instance_id" | "user_id">,
  after: { personDeletedLane: boolean; laneId: string | null; machineKey: string | null } & AfterDeleteOptions,
  now: number,
  reason?: string,
): Promise<void> {
  await env.DB.prepare(`
    update cloud_computers
    set mac_delete_after_save_at = coalesce(mac_delete_after_save_at, ?),
        mac_delete_after_save_json = ?
    where instance_id = ? and user_id = ? and deleted_at is not null
  `).bind(now, JSON.stringify({ ...(reason ? { reason } : {}), after }), computer.instance_id, computer.user_id).run();
}

/** Merges facts into a marked Mac's mark (`mac_delete_after_save_json`). */
async function setMarkFacts(env: CloudEnv, computer: Pick<ComputerRow, "instance_id" | "mac_delete_after_save_at">, facts: Record<string, unknown>): Promise<void> {
  await env.DB.prepare(`
    update cloud_computers set mac_delete_after_save_json = json_patch(case when json_valid(mac_delete_after_save_json) then mac_delete_after_save_json else '{}' end, ?)
    where instance_id = ? and mac_delete_after_save_at = ?
  `).bind(JSON.stringify(facts), computer.instance_id, computer.mac_delete_after_save_at ?? null).run();
}

/**
 * What a person's delete runs once its Mac is gone (`afterComputerDeleted`), held in the closed row's mark until it
 * ran: `afterDone` then. A failure stays for the next tick (`finishAfterSteps`), reported on the first and every
 * `AFTER_STEPS_REPORT_EVERY` more. Never throws.
 */
async function runAfterSteps(env: CloudEnv, computer: ComputerRow, after: AfterSteps, now: number, reason?: unknown): Promise<void> {
  try {
    // The lane and key as at the delete: the close clears the row's lane.
    const text = (value: unknown, fallback: string | null | undefined) => (typeof value === "string" ? value : fallback ?? null);
    // Legacy non-Mac retry marks (`scheduleAfterDeleteRetry`) stored `{ after }` without `reason`;
    // fall back to the computer's earliest delete-log reason so pre-deploy `bot_moved`/`moved` retries keep their data.
    let effectiveReason = typeof reason === "string" ? reason : null;
    if (effectiveReason == null && (after.keepChats !== true || after.keepBackups !== true)) {
      const logged = await env.DB.prepare(
        "select reason from cloud_delete_log where user_id = ? and instance_id = ? order by created_at asc limit 1",
      ).bind(computer.user_id, computer.instance_id).first<{ reason: string }>();
      effectiveReason = logged?.reason ?? null;
    }
    const finished = await afterComputerDeleted(
      env,
      { ...computer, lane_id: text(after.laneId, computer.lane_id), machine_key: text(after.machineKey, computer.machine_key) },
      after.personDeletedLane === true,
      afterDeleteOptionsFor(effectiveReason, after),
    );
    // Done only when every step went: a step that failed is tried again at the next tick.
    if (!finished) throw new Error("A step after the delete didn't finish.");
    await setMarkFacts(env, computer, { afterDone: true });
  } catch (error) {
    const prior = parseJsonColumn<{ afterTries?: unknown } | null>(computer.mac_delete_after_save_json ?? null, null, { launchId: computer.instance_id, column: "mac_delete_after_save_json" });
    const afterTries = (typeof prior?.afterTries === "number" ? prior.afterTries : 0) + 1;
    await setMarkFacts(env, computer, { afterTries, afterTriedAt: now }).catch(() => undefined);
    if (afterTries === 1 || afterTries % AFTER_STEPS_REPORT_EVERY === 0) {
      reportCloudFailure("cloud.mac_delete_after_steps_failed", { instanceId: computer.instance_id, tries: afterTries, message: error instanceof Error ? error.name : "unknown" });
    }
  }
}

/**
 * Deleted Macs whose after-steps (`runAfterSteps`) haven't run to the end: tried again, a share of the tick, the
 * longest waiting first (by the last try, else the mark), so rows that keep failing never hold the rest back.
 */
async function finishAfterSteps(env: CloudEnv, now: number, markSql: (path: string) => string): Promise<void> {
  const rows = (await env.DB.prepare(`
    select * from cloud_computers where deleted_at is not null and mac_delete_after_save_at is not null
      and ${markSql("$.after")} is not null and ${markSql("$.afterDone")} is null
    order by coalesce(${markSql("$.afterTriedAt")}, mac_delete_after_save_at) limit ?
  `).bind(UNJOINED_PER_TICK).all<ComputerRow>()).results ?? [];
  for (const computer of rows) {
    const why = parseJsonColumn<{ after?: AfterSteps; reason?: unknown } | null>(computer.mac_delete_after_save_json ?? null, null, { launchId: computer.instance_id, column: "mac_delete_after_save_json" });
    await runAfterSteps(env, computer, why?.after ?? {}, now, why?.reason);
  }
}

/**
 * A cancelled launch whose computer a keep already gave to the person (a
 * Retry's, `launchOwnsComputer`): it ends as a cancel's keep, so every screen
 * says the computer stayed (`keptComputerId`).
 */
async function noteKeptByOther(env: CloudEnv, row: LaunchRow, now: number): Promise<void> {
  await env.DB.prepare("update cloud_launches set error = ?, updated_at = ? where launch_id = ? and state = 'cancelled'")
    .bind(CLOUD_LAUNCH_CANCELLED_COMPUTER_KEPT, now, row.launch_id).run();
  row.state = "cancelled";
  row.error = CLOUD_LAUNCH_CANCELLED_COMPUTER_KEPT;
}

/**
 * The person's cancel of the queued message that started a continue launch
 * (`chatMessages.ts`): the launch's own cancel, with its rules for the
 * computer (deleted, or kept when someone used it; refused once the agent
 * started). Another account's launch doesn't exist for it.
 */
export async function cancelServerLaunch(env: CloudEnv, userId: string, launchId: string, deps: LaunchRouteDeps): Promise<Response> {
  const row = await readLaunch(env, launchId);
  if (!row || row.user_id !== userId) return fail("not_found", "DAEX Cloud has no such launch.", 404);
  return await handleCancel(env, row, deps);
}

async function handleCancel(env: CloudEnv, row: LaunchRow, deps: LaunchRouteDeps, request?: Request): Promise<Response> {
  const cannotDelete = () => fail("unavailable", "DAEX Cloud can't delete the computer right now. Delete it in Settings › DAEX Cloud.", 503);
  // The launch is cancelled; its computer's delete waits on the provider, and the server keeps trying (`markDeleteOwed`).
  const deleteOwed = () => fail(CLOUD_COMPUTER_DELETE_OWED_CODE, CLOUD_LAUNCH_DELETE_OWED, 503);
  // Sent only after the person saw that someone used the computer and chose to delete that work too.
  const deleteUsedComputer = request != null && new URL(request.url).searchParams.get("deleteComputer") === "1";
  if (row.state === "cancelled") {
    // A delete that failed last time is tried again while the computer is still on the account; a kept one stays.
    if (row.instance_id && row.error !== CLOUD_LAUNCH_CANCELLED_COMPUTER_KEPT && await ownedComputer(env, row.user_id, row.instance_id)) {
      if (!deps.provider) return cannotDelete();
      const deleted = await deleteLaunchComputer(env, deps.provider, row, deps.now, CANCEL_DELETE, { owe: true });
      if (deleted === "owed") return deleteOwed();
      if (deleted === "not_its") await noteKeptByOther(env, row, deps.now);
    }
    return json(recordOf(row, deps.now));
  }
  const stages = parseJsonColumn<CloudLaunchStage[]>(row.stages_json, [], { launchId: row.launch_id, column: "stages_json" });
  const agentStarted = stages.some((stage) => stage.id === AGENT_STAGE && stage.status !== "pending");
  if (row.state === "done" || agentStarted) {
    return fail("launch_started", "The lane already started. Delete its computer to stop it.", 409);
  }
  // Closed first, so the computer's next write is refused and a create in
  // flight deletes what it made. The computer to delete is the one the row
  // holds after this write: a create that adopted one since the read above is
  // deleted here, never left behind. The agent's stage is checked again in the
  // same write: a report that it started, landing since the read, wins.
  const closed = await env.DB.prepare(`
    update cloud_launches set state = 'cancelled', approval_url = null, sign_in_json = null, updated_at = ? where launch_id = ? and state not in ('done', 'cancelled')
      and not exists (
        select 1 from json_each(case when json_valid(stages_json) then stages_json else '[]' end)
        where json_extract(value, '$.id') = ? and coalesce(json_extract(value, '$.status'), 'pending') <> 'pending'
      )
    returning instance_id
  `).bind(deps.now, row.launch_id, AGENT_STAGE).first<{ instance_id: string | null }>();
  const latest = (await readLaunch(env, row.launch_id))!;
  if (!closed) {
    // Another cancel won (its delete is retried like any), or the launch finished meanwhile.
    if (latest.state === "cancelled") return await handleCancel(env, latest, deps, request);
    return fail("launch_started", "The lane already started. Delete its computer to stop it.", 409);
  }
  let kept = false;
  if (closed.instance_id) {
    const target = { ...latest, instance_id: closed.instance_id };
    // Someone used the computer (a terminal, another chat): without the person's confirm, given after the
    // warning, the launch ends and the computer stays theirs, a plain computer, like a Retry's keep.
    kept = !deleteUsedComputer && await ownedComputer(env, row.user_id, closed.instance_id) != null && await launchComputerInUse(env, target, deps.now);
    if (kept) {
      await env.DB.batch([
        env.DB.prepare("update cloud_launches set error = ?, updated_at = ? where launch_id = ? and state = 'cancelled'")
          .bind(CLOUD_LAUNCH_CANCELLED_COMPUTER_KEPT, deps.now, row.launch_id),
        // The launch's create can't take it back as its own (`replayRequest`).
        env.DB.prepare("update cloud_computers set request_id = null where instance_id = ? and user_id = ? and request_id = ?")
          .bind(closed.instance_id, row.user_id, row.launch_id),
      ]);
      latest.error = CLOUD_LAUNCH_CANCELLED_COMPUTER_KEPT;
      latest.instance_id = closed.instance_id;
      // Pricing v3: as a Retry's keep, the chat that never started holds no ad price on it (`releaseFirstProof`).
      const stored = parseJsonColumn<CloudServerLaunchRequest | null>(latest.request_json, null, { launchId: row.launch_id, column: "request_json" });
      if (stored?.chat) await releaseFirstProof(env as GravityEnv, row.user_id, closed.instance_id, stored.chat.messageId ?? row.launch_id, deps.now);
      logCloud("cloud.launch_computer_kept", { launchId: row.launch_id, instanceId: closed.instance_id, why: "cancel" });
    } else {
      if (!deps.provider) return cannotDelete();
      const deleted = await deleteLaunchComputer(env, deps.provider, target, deps.now, CANCEL_DELETE, { owe: true });
      if (deleted === "not_its") {
        await noteKeptByOther(env, latest, deps.now);
        kept = true;
      }
      if (deleted === "owed") {
        logCloud("cloud.launch_cancelled", { userId: row.user_id, launchId: row.launch_id, instanceId: closed.instance_id, kept, owed: true });
        if (row.state === "waiting_for_sign_in" && request) noteSignInStep(env, deps, row, "cancelled", signInClientOf(request), deps.now);
        return deleteOwed();
      }
    }
  }
  logCloud("cloud.launch_cancelled", { userId: row.user_id, launchId: row.launch_id, instanceId: closed.instance_id, kept });
  if (row.state === "waiting_for_sign_in" && request) noteSignInStep(env, deps, row, "cancelled", signInClientOf(request), deps.now);
  // The answer carries the wait's end note, as a read does (a client shows it from this answer).
  const record = recordOf(latest, deps.now);
  await withSignInFacts(env, [{ row: latest, answer: record }], deps);
  return json(record);
}

/* ---- A waiting chat moves to DAEX Free Models ---- */

/**
 * A Retry of a launch whose chat the person moved to a free model in its
 * sign-in step. A client that sends the first choice again (its own copy of
 * the request) starts the free model, not the sign-in the person skipped. A
 * different choice is the person's and goes as sent.
 */
function keepFreeModelMove(existing: LaunchRow, parsed: ParsedLaunchRequest): ParsedLaunchRequest {
  const stored = parseJsonColumn<CloudServerLaunchRequest | null>(existing.request_json, null, { launchId: existing.launch_id, column: "request_json" });
  const moved = stored?.chat?.switchedFrom;
  if (!moved || !stored?.chat || !parsed.chat) return parsed;
  if ((stored.chat.messageId ?? existing.launch_id) !== parsed.chat.messageId) return parsed;
  if (parsed.chat.provider !== moved.provider || parsed.chat.modelId !== moved.modelId) return parsed;
  return { ...parsed, chat: { ...parsed.chat, provider: stored.chat.provider, modelId: stored.chat.modelId, effort: null, fast: false, switchedFrom: moved } };
}

/**
 * `POST /cloud/launches/:launch/free-model`: the person's chat launch, while
 * it waits in its sign-in step, starts on a free model instead, with its
 * first message unchanged, on the same computer: the computer reads the new
 * provider and model on its next read of the launch and starts the chat.
 * The first DAEX Free Model when they can take the chat (409
 * `free_models_consent` while the account has no answer). For a client that
 * sends `CLOUD_LAUNCH_ZEN_QUERY`, OpenCode Zen's free model
 * (`ZEN_SWITCH_MODEL`, the one the step's `freeModel` then names) when they
 * can't or the account said no to them. Any other client gets 409
 * `free_models_unavailable` when they can't and `free_models_consent` after a
 * no. Once per launch: a later call answers the record as it is.
 */
async function handleFreeModel(request: Request, env: CloudEnv, row: LaunchRow, deps: LaunchRouteDeps): Promise<Response> {
  const body = (await readJson(request)) ?? {};
  // An outside agent never takes this step for the person.
  if (body.origin === "mcp") return fail("outside_agent", "Only you can choose this for your chat.", 403);
  const stored = parseJsonColumn<CloudServerLaunchRequest | null>(row.request_json, null, { launchId: row.launch_id, column: "request_json" });
  // Already on a free model (this call ran before): the same answer again.
  if (row.kind === "chat" && stored?.chat && isFreeModelId(stored.chat.modelId)) {
    const record = recordOf(row, deps.now);
    await withSignInFacts(env, [{ row, answer: record }], deps);
    return json(record);
  }
  if (!canSwitchToFreeModel(row, stored)) return fail("launch_not_waiting", "This chat isn't waiting for a sign-in any more.", 409);
  const gate: FreeModelGate = deps.freeModelGate ? await deps.freeModelGate() : { kind: "unavailable", message: "DAEX Free Models aren't available right now." };
  // No answer yet: the client asks, then calls again. A client that doesn't know Zen's free model is asked after a no too.
  if (gate.kind === "consent" || (gate.kind === "declined" && !deps.zenFreeModel)) return fail("free_models_consent", "Turn on DAEX Free Models first.", 409);
  // A client that doesn't know Zen's free model has no free way out when DAEX Free Models can't take it.
  if (gate.kind === "unavailable" && !deps.zenFreeModel) return fail("free_models_unavailable", gate.message, 409);
  // DAEX Free Models with the yes; else Zen's free model, which needs no yes.
  const toDaex = gate.kind === "ok";
  const toModelId = toDaex ? SWITCH_FREE_MODEL.id : ZEN_SWITCH_MODEL.modelId;
  const chat = stored!.chat!;
  const next: CloudServerLaunchRequest = {
    ...stored!,
    // The first message, its attachments and its id stay as they are.
    // What it asked for first: a Retry that sends it again keeps the free model (`keepFreeModelMove`).
    chat: { ...chat, provider: "opencode", modelId: toModelId, effort: null, fast: false, switchedFrom: { provider: chat.provider, modelId: chat.modelId } },
  };
  const written = await env.DB.prepare(`
    update cloud_launches set request_json = ?, updated_at = ? where launch_id = ? and state = 'waiting_for_sign_in' and request_json = ?
  `).bind(JSON.stringify(next), deps.now, row.launch_id, row.request_json).run();
  const latest = (await readLaunch(env, row.launch_id))!;
  if ((written.meta?.changes ?? 0) !== 1) {
    // Another call switched it, or the step ended meanwhile.
    const latestRequest = parseJsonColumn<CloudServerLaunchRequest | null>(latest.request_json, null, { launchId: latest.launch_id, column: "request_json" });
    if (latestRequest?.chat && isFreeModelId(latestRequest.chat.modelId)) return json(recordOf(latest, deps.now));
    return fail("launch_not_waiting", "This chat isn't waiting for a sign-in any more.", 409);
  }
  noteSignInStep(env, deps, row, "free_model", signInClientOf(request), deps.now);
  // The person watches this DAEX Free Models chat from here (`freeModels.ts`), as with a chat started on one.
  // Zen's free model shows no cards, so there is nothing to watch.
  if (toDaex) {
    await noteFreeModelLaunch(env as Parameters<typeof noteFreeModelLaunch>[0], row.user_id, request, row.launch_id, deps.now).catch((error: unknown) => {
      reportCloudFailure("cloud.free_models.launch_note_failed", { message: error instanceof Error ? error.message : "unknown" });
    });
  }
  logCloud("cloud.launch_free_model", { userId: row.user_id, launchId: row.launch_id, model: toDaex ? "daex" : "zen" });
  const record = recordOf(latest, deps.now);
  await withSignInFacts(env, [{ row: latest, answer: record }], deps);
  return json(record);
}

/* ---- The account-token routes ---- */

export async function routeLaunches(request: Request, path: string, env: CloudEnv, userId: string, routeDeps: LaunchRouteDeps): Promise<Response> {
  // Only a client that says it knows Zen's free model at the sign-in step gets it offered (`CLOUD_LAUNCH_ZEN_QUERY`).
  const deps: LaunchRouteDeps = { ...routeDeps, zenFreeModel: new URL(request.url).searchParams.get(CLOUD_LAUNCH_ZEN_QUERY) === "1" };
  if (path === CLOUD_PATHS.launches) {
    if (request.method === "POST") return handleStart(request, env, userId, deps);
    if (request.method === "GET" && new URL(request.url).searchParams.get("active") === "1") return handleActiveList(env, userId, deps);
    return notFound();
  }
  const route = launchRouteOf(path);
  if (!route) return notFound();
  const { launchId, action, rest } = route;
  if (action === "messages") {
    const row = await ownLaunch(env, userId, launchId);
    return row ? await routeLaunchMessages(request, env, row, rest, deps.now) : notFound();
  }
  if (action === "files" && rest.length === 1) {
    if (request.method === "PUT") return handlePutFile(request, env, userId, launchId, rest[0]!, deps.now);
    if (request.method === "GET") {
      const row = await ownLaunch(env, userId, launchId);
      return row ? handleGetFile(env, row, rest[0]!) : notFound();
    }
    return notFound();
  }
  if (rest.length) return notFound();
  const row = await ownLaunch(env, userId, launchId);
  if (!row) return notFound();
  if (action === undefined) {
    if (request.method === "GET") {
      const record = recordOf(row, deps.now);
      await withSignInFacts(env, [{ row, answer: record }], deps);
      return json(await withMacFacts(env, record, userId));
    }
    if (request.method === "DELETE") return await followedBy(await handleCancel(env, row, deps, request), env, launchId, deps);
    return notFound();
  }
  if (action === "stages" && request.method === "PUT") return await followedBy(await handleStages(request, env, row, deps.now, deps), env, launchId, deps);
  if (action === "free-model" && request.method === "POST") return await followedBy(await handleFreeModel(request, env, row, deps), env, launchId, deps);
  return notFound();
}

/* ---- The caller's launches in progress ---- */

/** Most launches the active list answers. */
const ACTIVE_LIST_LIMIT = 50;
/** A failed launch stays on the active list this long, so a person who closed the tab still sees why. */
const ACTIVE_FAILED_MS = 24 * 60 * 60_000;

async function handleActiveList(env: CloudEnv, userId: string, deps: Pick<LaunchRouteDeps, "now" | "signInExtras" | "zenFreeModel">): Promise<Response> {
  const now = deps.now;
  const rows = (await env.DB.prepare(`
    select * from cloud_launches
    where user_id = ? and state not in ('draft', 'done', 'cancelled') and (state <> 'failed' or updated_at > ?)
      -- A computer with nothing on it is followed by its own caller (a move, the phone's new computer), never listed:
      -- an older app reads every row here as a chat or a lane.
      and coalesce(kind, '') not in ('machine', 'bot')
      -- A launch still "in progress" on a deleted computer is not (one left from before the delete closed it).
      -- A failure stays for its window with its error and Retry; a Retry in flight stays too.
      and (state in ('failed', 'retrying')
        or not exists (select 1 from cloud_computers c where c.instance_id = cloud_launches.instance_id and c.deleted_at is not null))
      -- A failure a later launch of the same lane replaced has nothing left to retry.
      and (state <> 'failed' or lane_id is null or not exists (
        select 1 from cloud_launches later
        where later.user_id = cloud_launches.user_id and later.lane_id = cloud_launches.lane_id
          and later.created_at > cloud_launches.created_at and later.state not in ('draft', 'cancelled')))
    order by created_at desc limit ?
  `).bind(userId, now - ACTIVE_FAILED_MS, ACTIVE_LIST_LIMIT).all<LaunchRow>()).results ?? [];
  const entries = rows.map((row) => ({ row, answer: summaryOf(row, now) }));
  await withSignInFacts(env, entries, deps);
  const answer: CloudLaunchList = { launches: entries.map((entry) => entry.answer) };
  return json(answer);
}

/** A write that changed the launch tells `onProgress` (an automation's run). Its failure never fails the write. */
async function followedBy(response: Response, env: CloudEnv, launchId: string, deps: LaunchRouteDeps): Promise<Response> {
  if (!deps.onProgress || !response.ok) return response;
  const row = await readLaunch(env, launchId);
  if (row) {
    await deps.onProgress(recordOf(row, deps.now)).catch((error: unknown) => {
      reportCloudFailure("cloud.launch_progress_follow_failed", { launchId, error: error instanceof Error ? error.message : "unknown" });
    });
  }
  return response;
}

/* ---- The join: the computer, with no account token ---- */

/** The page a person opens to approve the computer's device sign-in. */
function approvalPageOf(env: CloudEnv, request: Request, userCode: string): string {
  const origin = trustedHttpsOrigin(env.DEVICE_PAGE_ORIGIN, { requireExactOrigin: true }) ?? new URL(request.url).origin;
  return `${origin}/device?user_code=${encodeURIComponent(userCode)}`;
}

/** Whether the provider's own record says this computer was made for this launch. */
async function instanceIsLaunchs(provider: CloudProvider, instanceId: string, launchId: string): Promise<boolean | "unreadable"> {
  try {
    const instance = await provider.getInstance(instanceId);
    return instance.status !== "deleted" && instance.metadata[CLOUD_LAUNCH_METADATA.launchId] === launchId;
  } catch (error) {
    if (error instanceof CloudProviderError && error.status === 404) return false;
    reportCloudFailure("cloud.launch_join_check_failed", { launchId, code: error instanceof CloudProviderError ? error.code : "unknown" });
    return "unreadable";
  }
}

/** The join's sentence when the sign-in link couldn't be minted, by the device approval's error. */
const MINT_FAILED: Record<string, string> = {
  expired: "The computer's sign-in expired. It starts a new one.",
  not_found: "DAEX has no such sign-in. The computer starts a new one.",
  already_used: "That sign-in was already used. The computer starts a new one.",
};
const MINT_UNAVAILABLE = "DAEX's account service can't approve sign-ins right now. Try again in a moment.";

/**
 * Whether the device sign-in a launch's join named was approved: the computer
 * holds (or can still collect) its session, so it never needs to join again.
 */
async function signInApproved(env: CloudEnv, userCode: string | null): Promise<boolean> {
  if (!userCode) return false;
  const signIn = await findByUserCode(env, userCode);
  return signIn?.status === "approved" || signIn?.status === "consumed";
}

/**
 * `POST /cloud/launches/:launch/join`. The code is checked before anything
 * else is read for the caller: its hash, then its time. The code is the only
 * proof; the header and the provider's metadata only name the computer, and
 * must name the launch's. A computer whose launch's create hasn't finished
 * (`making`, no computer recorded yet) is told to ask again
 * (`join_not_ready`). Claimed atomically while the launch is still joining,
 * then the link is minted for the launch's own account; a link that couldn't
 * be minted puts the claim back, so the computer can ask again with a fresh
 * sign-in. A code already spent may join again while the launch is
 * `joining` or `needs_approval` and the sign-in it named was not approved (a
 * brain that restarted mid-sign-in, a lost answer), at most `MAX_REJOINS`
 * times: that join names a fresh device sign-in, and an approval page shown
 * for the old one is withdrawn.
 */
export async function handleLaunchJoin(request: Request, env: CloudEnv, path: string, deps: { provider: CloudProvider | null; now: number }): Promise<Response> {
  const route = launchRouteOf(path);
  const launchId = route?.launchId ?? "";
  if (!UUID.test(launchId)) return notFound();
  const body = await readJson(request);
  if (!body) return badRequest(UNREADABLE_REQUEST_MESSAGE);
  const nonce = typeof body.nonce === "string" && body.nonce.length >= 20 && body.nonce.length <= 200 ? body.nonce : null;
  if (!nonce) return fail("join_refused", JOIN_REFUSED, 403);
  const row = await readLaunch(env, launchId);
  if (!row?.join_hash || !sameDigest(await sha256Hex(nonce), row.join_hash)) return fail("join_refused", JOIN_REFUSED, 403);
  const { now } = deps;
  // The create's answer was lost and no adoption (the minute tick, or a retried start) linked the computer yet: its code is right, its window not open.
  if (row.state === "making" && !row.instance_id) return joinNotReady();
  if (row.join_expires_at == null || row.join_expires_at <= now) return fail("join_expired", "This computer's join code expired. Cancel the launch and start it again.", 410);
  const joinExpiresAt = row.join_expires_at;
  const instanceId = request.headers.get(CLOUD_INSTANCE_HEADER)?.trim() ?? "";
  if (!instanceId || instanceId !== row.instance_id) {
    logCloud("cloud.launch_join_wrong_computer", { launchId });
    return fail("join_refused", JOIN_REFUSED, 403);
  }
  if (row.state === "cancelled" || row.state === "failed" || row.state === "done" || row.state === "retrying") return fail("launch_closed", "This launch isn't running.", 409);

  if (body.needsApproval === true) {
    // Only after the code was spent by this computer: it names the sign-in a person approves.
    if (row.join_used_at == null || !row.join_user_code) return fail("join_refused", JOIN_REFUSED, 403);
    if (row.state !== "joining" && row.state !== "needs_approval") return fail("launch_closed", "This launch is past its join.", 409);
    // A sign-in the person didn't approve in its 10 minutes is replaced by a
    // fresh one from the same computer; the person still approves it themselves.
    const freshCode = typeof body.userCode === "string" ? normalizeUserCode(body.userCode) : null;
    // A sign-in already approved is never swapped for another: the computer has its session.
    if (freshCode && freshCode !== row.join_user_code && await signInApproved(env, row.join_user_code)) {
      return fail("join_used", "This computer's join code was already used.", 409);
    }
    const userCode = freshCode ?? row.join_user_code;
    await env.DB.prepare(`
      update cloud_launches set state = 'needs_approval', join_user_code = ?, approval_url = ?, updated_at = ? where launch_id = ? and state in ('joining', 'needs_approval')
    `).bind(userCode, approvalPageOf(env, request, userCode), now, launchId).run();
    logCloud("cloud.launch_needs_approval", { launchId });
    return json({ ok: true, state: "needs_approval", joinExpiresAt });
  }

  const rejoin = row.join_used_at != null;
  const joinUsed = () => fail("join_used", "This computer's join code was already used.", 409);
  if (rejoin && row.state !== "joining" && row.state !== "needs_approval") return joinUsed();
  if (rejoin && (row.join_rejoins >= MAX_REJOINS || await signInApproved(env, row.join_user_code))) {
    logCloud("cloud.launch_rejoin_refused", { launchId, rejoins: row.join_rejoins });
    return joinUsed();
  }
  const userCode = typeof body.userCode === "string" ? normalizeUserCode(body.userCode) : null;
  if (!userCode) return badRequest("The join needs the computer's sign-in code.");
  if (!deps.provider) return fail("unavailable", "DAEX Cloud can't check this computer right now. Try again soon.", 503);
  const isLaunchs = await instanceIsLaunchs(deps.provider, instanceId, launchId);
  if (isLaunchs === "unreadable") return fail("unavailable", "DAEX Cloud can't check this computer right now. Try again soon.", 503);
  if (!isLaunchs) {
    reportCloudFailure("cloud.launch_join_metadata_mismatch", { launchId });
    return fail("join_refused", JOIN_REFUSED, 403);
  }
  // The claim holds only if nothing moved since the read: the same spend (none,
  // or the one a rejoin saw), the same rejoin count, the code, its time, the
  // computer, and a launch still joining (a cancel during the provider check
  // above wins). A rejoin counts against `MAX_REJOINS`.
  const rejoinCount = rejoin ? 1 : 0;
  const claimed = await env.DB.prepare(`
    update cloud_launches set join_used_at = ?, join_user_code = ?, approval_url = null, join_rejoins = join_rejoins + ?,
      state = case when state = 'needs_approval' then 'joining' else state end, updated_at = ?
    where launch_id = ? and coalesce(join_used_at, 0) = ? and join_rejoins = ? and join_hash = ? and join_expires_at > ? and instance_id = ?
      and state in ('joining', 'needs_approval')
  `).bind(now, userCode, rejoinCount, now, launchId, row.join_used_at ?? 0, row.join_rejoins, row.join_hash, now, instanceId).run();
  if ((claimed.meta?.changes ?? 0) !== 1) {
    const latest = await readLaunch(env, launchId);
    return latest && latest.state !== "joining" && latest.state !== "needs_approval"
      ? fail("launch_closed", "This launch isn't running.", 409)
      : joinUsed();
  }
  const link = await mintDeviceApprovalLink(env, { userId: row.user_id, userCode, origin: new URL(request.url).origin }, resolveDeviceRequestOptions({}));
  if (!link.ok) {
    // Back to what the claim found: an unspent code stays unspent, and a rejoin that minted nothing isn't counted.
    logCloud("cloud.launch_join_mint_failed", { launchId, error: link.error, rejoin });
    await env.DB.prepare("update cloud_launches set join_used_at = ?, join_user_code = ?, join_rejoins = join_rejoins - ? where launch_id = ? and join_used_at = ?")
      .bind(row.join_used_at, row.join_user_code, rejoinCount, launchId, now).run();
    return fail(link.error, MINT_FAILED[link.error] ?? MINT_UNAVAILABLE, link.status);
  }
  // The computer signs in to Clerk next, from this address: Clerk's "new device" email for that sign-in isn't sent
  // (`newDeviceEmail.ts`). Before the link is answered, so the note is there first. Never fails the join.
  // The network the computer joined from is ADE Cloud's own (Free Small's tripwire, `sponsoredSmall.ts`). Never fails the join.
  await Promise.all([
    expectCloudComputerSignIn(env, row.user_id, request, now),
    noteComputerJoin(env, instanceId, requestNetwork(request)).catch((error: unknown) => {
      reportCloudFailure("cloud.computer_join_network_failed", { message: error instanceof Error ? error.message : "unknown" });
    }),
  ]);
  logCloud("cloud.launch_joined", { launchId, userId: row.user_id, rejoin });
  return json({ url: link.url, joinExpiresAt });
}

/* ---- The minute cron ---- */

/**
 * How long after its launch left `joining` a computer is still taken as just signed in: its first check-in can land
 * after the tick that sees the launch move on (an approval that took longer than the no-check-in limit).
 */
const JUST_JOINED_MS = 5 * 60_000;

/**
 * The computers the no-check-in sleep leaves awake: a launch still joining inside its window, or one that joined
 * and moved on in the last `JUST_JOINED_MS` (not failed or cancelled).
 */
export async function computersJoiningLaunches(env: CloudEnv, now: number): Promise<Set<string>> {
  const rows = (await env.DB.prepare(`
    select instance_id from cloud_launches where instance_id is not null and (
      (state in ('joining', 'needs_approval') and join_expires_at > ?)
      or (join_used_at is not null and state not in ('joining', 'needs_approval', 'failed', 'cancelled') and updated_at > ?)
    )
  `).bind(now, now - JUST_JOINED_MS).all<{ instance_id: string }>()).results ?? [];
  return new Set(rows.map((row) => row.instance_id));
}


/**
 * How long past its join window a launch whose computer never signed in is
 * left alone: a join claimed in the window's last minute can still have its
 * sign-in approved (10 minutes) and report `joined`.
 */
const JOIN_GIVE_UP_GRACE_MS = 15 * 60_000;
/** Most never-joined launches one tick ends; the rest wait for the next. */
const UNJOINED_PER_TICK = 20;
/**
 * A person's start that made nothing is ended this long after its start (or
 * its Retry). A start that is only slow holds its reservation until the tick
 * adopts its computer or, after `PENDING_TIMEOUT_MS` with nothing made,
 * releases it; only then, and never while a reservation or computer of its
 * request is left, is it ended.
 */
const MADE_NOTHING_AFTER_MS = PENDING_TIMEOUT_MS + 5 * 60_000;
/**
 * How long a launch may sit in its sign-in step with no word from its
 * computer before the server ends it and deletes the computer (each report
 * moves `updated_at`). The real end is the computer's: its wait
 * (`cloudSignInWaitMsFor`, 30 minutes, a cloud Mac 10) reports the timeout,
 * or, from a computer that names `expiresAt`, `CLOUD_SIGN_IN_END_GRACE_MS`
 * after it (`signInEndedSql`). This one is for an older computer gone silent.
 */
const SIGN_IN_WAIT_MS = 45 * 60_000;
/** The computer's own timeout reports the same error, so both end the same way. */
const SIGN_IN_NEVER_FINISHED = CLOUD_LAUNCH_SIGN_IN_TIMED_OUT;
/** The sign-in timeout in its current or earlier words (a released computer's report, an older row). */
const isSignInNeverFinished = (error: string | null | undefined): boolean =>
  error === SIGN_IN_NEVER_FINISHED || error === LEGACY_CLOUD_LAUNCH_SIGN_IN_TIMED_OUT;
/** A waiting launch past its end: silent for `SIGN_IN_WAIT_MS`, or past the `expiresAt` its computer named plus the grace. Binds: the two cut-offs. */
const signInEndedSql = "(updated_at <= ? or coalesce(json_extract(sign_in_json, '$.expiresAt'), 9007199254740991) <= ?)";
/** The server's own endings: the computer is deleted with or after them, so no report brings the launch back. */
const serverEnded = (error: string | null): boolean => error === JOIN_NEVER_FINISHED || isSignInNeverFinished(error)
  || error === LAUNCH_COMPUTER_DELETED || error === LEGACY_LAUNCH_COMPUTER_DELETED || stoppedEnded(error);
/** The endings `failStoppedLaunches` writes: its computer stays stopped, so no late report brings the launch back. */
const STOPPED_ENDINGS: readonly string[] = [CLOUD_LAUNCH_COMPUTER_STOPPED, ACCOUNT_BLOCKED_MESSAGE, ...Object.values(CLOUD_MAC_START_FAILED_SENTENCES)];
const stoppedEnded = (error: string | null): boolean =>
  error != null && (STOPPED_ENDINGS.includes(error) || error.startsWith(CLOUD_LAUNCH_OUT_OF_CREDITS));

/**
 * The launch states before its chat starts, where a stopped computer can't go
 * on by itself (`running`: its setup, until the agent's stage starts).
 */
const BEFORE_CHAT_STATES = ["joining", "needs_approval", "joined", "waiting_for_sign_in", "running"] as const;
/** The server's own stops, which nothing undoes by itself (a stopped computer doesn't wake on a request): the launch ends at once. */
const SERVER_STOP_REASONS: ReadonlySet<string> = new Set(["out_of_hours", "blocked", "user"]);
/**
 * Any other stop (one the provider reported, a Mac's: `boot_failed`,
 * `mac_switch_off`, …) ends the launch only after this long: the code that
 * stopped it may end the launch itself with its own sentence first, and a
 * launch whose state changed is left as it is. A Mac whose start failed for
 * good (`mac_start_failed`: no stopped Mac comes back by itself) doesn't wait,
 * except after the boot cap's own stop (`boot_failed`), and its launch ends
 * with the Mac's own sentence.
 */
const OTHER_STOP_GRACE_MS = 10 * 60_000;

/**
 * Launches whose computer the server stopped before the chat started (the
 * credits ran out, a block, a person's stop; `cloud_power_log` says which):
 * they fail at the next tick with why and what to do (any other stop after
 * `OTHER_STOP_GRACE_MS`), instead of a spinner until
 * the join or sign-in window ends. The stop already ended the meter; Retry
 * deletes the stopped computer and makes a new one. A free sign-in wait isn't
 * stopped at 0 credits (`stopAll` skips a free window), so it isn't ended here.
 */
async function failStoppedLaunches(env: CloudEnv, now: number, onProgress?: (record: CloudLaunchRecord) => Promise<void>): Promise<number> {
  const rows = (await env.DB.prepare(`
    select l.*, c.status_changed_at as stopped_at, c.type as computer_type, c.cpu as computer_cpu, c.memory_gb as computer_memory_gb,
      c.provider as computer_provider, c.mac_start_failed,
      (select p.reason from cloud_power_log p where p.instance_id = l.instance_id and p.action = 'stop' order by p.created_at desc limit 1) as stop_reason
    from cloud_launches l join cloud_computers c on c.instance_id = l.instance_id and c.user_id = l.user_id
    where l.state in (select value from json_each(?)) and c.status = 'stopped' and c.deleted_at is null limit ?
  `).bind(JSON.stringify(BEFORE_CHAT_STATES), UNJOINED_PER_TICK).all<LaunchRow & StoppedComputerFacts>()).results ?? [];
  let ended = 0;
  for (const row of rows) {
    // The agent started: the lane is the person's, and its chat ended or rests like any other.
    if (row.state === "running" && agentStartedIn(row)) continue;
    const macFailed = row.computer_provider === "nomac" && row.mac_start_failed && Object.hasOwn(CLOUD_MAC_START_FAILED_SENTENCES, row.mac_start_failed)
      ? CLOUD_MAC_START_FAILED_SENTENCES[row.mac_start_failed as keyof typeof CLOUD_MAC_START_FAILED_SENTENCES]
      : null;
    // The boot cap's own stop (`bootFailed`: stop, then mac_start_failed, then its launch end, three writes)
    // waits the grace like any other, so its own sentence wins; after it, the Mac's sentence ends the launch.
    const waits = !SERVER_STOP_REASONS.has(row.stop_reason ?? "") && (!macFailed || row.stop_reason === "boot_failed");
    if (waits && now - (row.stopped_at ?? now) < OTHER_STOP_GRACE_MS) continue;
    const small = cloudSizeFor(row.computer_type, row.computer_cpu, row.computer_memory_gb)?.tier === "small";
    const error = macFailed ?? await stoppedLaunchSentence(env, row.user_id, row.stop_reason, now, small).catch((cause: unknown) => {
      reportCloudFailure("cloud.launch_stopped_sentence_failed", { launchId: row.launch_id, message: cause instanceof Error ? cause.name : "unknown" });
      return CLOUD_LAUNCH_COMPUTER_STOPPED;
    });
    const failed = await env.DB.prepare(`
      update cloud_launches set state = 'failed', error = ?, approval_url = null, sign_in_json = null, updated_at = ?
      where launch_id = ? and instance_id = ? and state = ? and updated_at = ?
        and exists (select 1 from cloud_computers where instance_id = ? and status = 'stopped' and deleted_at is null)
    `).bind(error, now, row.launch_id, row.instance_id, row.state, row.updated_at, row.instance_id).run();
    if ((failed.meta?.changes ?? 0) !== 1) continue;
    ended += 1;
    logCloud("cloud.launch_computer_stopped", { userId: row.user_id, launchId: row.launch_id, instanceId: row.instance_id, reason: macFailed ? `mac_start_failed:${row.mac_start_failed}` : row.stop_reason ?? "unknown" });
    try {
      await failQueuedMessagesStatement(env, row.launch_id, error, now).run();
      const latest = await readLaunch(env, row.launch_id);
      if (latest && onProgress) await onProgress(recordOf(latest, now));
    } catch (cause) {
      reportCloudFailure("cloud.launch_stopped_end_failed", { launchId: row.launch_id, message: cause instanceof Error ? cause.name : "unknown" });
    }
  }
  return ended;
}

type StoppedComputerFacts = {
  stop_reason: string | null;
  stopped_at: number | null;
  computer_type: string | null;
  computer_cpu: number | null;
  computer_memory_gb: number | null;
  computer_provider: string | null;
  mac_start_failed: string | null;
};

/** Why a launch's computer stopped, and what the person can do, by the stop's reason and the computer's size. */
async function stoppedLaunchSentence(env: CloudEnv, userId: string, reason: string | null, now: number, small: boolean): Promise<string> {
  if (reason === "blocked") return ACCOUNT_BLOCKED_MESSAGE;
  if (reason !== "out_of_hours") return CLOUD_LAUNCH_COMPUTER_STOPPED;
  // The way out the out-of-credits refusal names for this account (`outOfHours` in routes.ts).
  const account = await loadAccount(env, userId, now);
  if (account.free_github_hold != null) {
    const held = await freePlanGithubOf(env, account).catch(() => null);
    if (held && held.state !== "ok") return `${CLOUD_LAUNCH_OUT_OF_CREDITS} ${held.sentence}`;
  }
  if (account.plan !== "free") return CLOUD_LAUNCH_OUT_OF_CREDITS + CLOUD_LAUNCH_OUT_OF_CREDITS_WAY_OUT[boughtPlanIdOf(account) === "max" ? "credits_top" : "credits"];
  if (hasNoFreePlan(account)) return CLOUD_LAUNCH_OUT_OF_CREDITS + CLOUD_LAUNCH_OUT_OF_CREDITS_WAY_OUT.plan;
  const gravity = env as Parameters<typeof smallUsesNoHours>[0];
  if (await smallUsesNoHours(gravity, account)) return CLOUD_LAUNCH_OUT_OF_CREDITS + CLOUD_LAUNCH_OUT_OF_CREDITS_WAY_OUT.small_free;
  const wayOut = await freeSmallWayOut(gravity, account);
  // A bigger computer: Retry makes the same size, which 0 credits refuses, so the way out is a new start on Small.
  if (wayOut && !small) return CLOUD_LAUNCH_OUT_OF_CREDITS + CLOUD_LAUNCH_OUT_OF_CREDITS_WAY_OUT[`${wayOut}_bigger`];
  return CLOUD_LAUNCH_OUT_OF_CREDITS + CLOUD_LAUNCH_OUT_OF_CREDITS_WAY_OUT[wayOut ?? "plan"];
}

/**
 * Launches whose computer never signed in, past the join window and a grace:
 * reads already showed them failed, and now the computer is deleted and the
 * row says failed, so it stops counting against the account's computers and
 * disk. The computer goes first: a delete that fails leaves the launch for the
 * next tick. `onProgress` follows each (an automation's run ends with it). One
 * indexed read when there are none.
 */
export async function failUnjoinedLaunches(
  env: CloudEnv,
  deps: { provider: CloudProvider | null; now?: number; onProgress?: (record: CloudLaunchRecord) => Promise<void> },
): Promise<number> {
  const now = deps.now ?? Date.now();
  let ended = await failStoppedLaunches(env, now, deps.onProgress);
  const rows = (await env.DB.prepare(`
    select * from cloud_launches where state in ('joining', 'needs_approval') and join_expires_at <= ? limit ?
  `).bind(now - JOIN_GIVE_UP_GRACE_MS, UNJOINED_PER_TICK).all<LaunchRow>()).results ?? [];
  const provider = deps.provider;
  if (!provider) return ended;
  for (const row of rows) {
    // Claimed first: a join that lands after this read finds the launch closed
    // (`launch_closed`), and one that landed before it makes this claim miss,
    // so a computer that did join is never deleted.
    const failed = await env.DB.prepare(`
      update cloud_launches set state = 'failed', error = ?, approval_url = null, updated_at = ?
      where launch_id = ? and state in ('joining', 'needs_approval') and join_expires_at <= ?
    `).bind(JOIN_NEVER_FINISHED, now, row.launch_id, now - JOIN_GIVE_UP_GRACE_MS).run();
    if ((failed.meta?.changes ?? 0) !== 1) continue;
    try {
      await deleteLaunchComputer(env, provider, row, now, { who: "launch_join", reason: "launch_never_joined" });
    } catch (error) {
      // The read below tries the delete again on later ticks, until the computer is gone.
      reportCloudFailure("cloud.launch_never_joined_end_failed", { launchId: row.launch_id, code: error instanceof CloudProviderError ? error.code : "unknown" });
    }
    try {
      ended += 1;
      logCloud("cloud.launch_never_joined", { userId: row.user_id, launchId: row.launch_id, instanceId: row.instance_id });
      const latest = await readLaunch(env, row.launch_id);
      if (latest && deps.onProgress) await deps.onProgress(recordOf(latest, now));
    } catch (error) {
      reportCloudFailure("cloud.launch_never_joined_end_failed", { launchId: row.launch_id, code: error instanceof CloudProviderError ? error.code : "unknown" });
    }
  }
  // A launch that waited on a provider sign-in too long: nothing of the agent
  // ran, so it ends like a computer that never joined (the computer gives up
  // on its own first; this is for one that stopped answering).
  const stalled = (await env.DB.prepare(`
    select * from cloud_launches where state = 'waiting_for_sign_in' and ${signInEndedSql} limit ?
  `).bind(now - SIGN_IN_WAIT_MS, now - CLOUD_SIGN_IN_END_GRACE_MS, UNJOINED_PER_TICK).all<LaunchRow>()).results ?? [];
  for (const row of stalled) {
    const failed = await env.DB.prepare(`
      update cloud_launches set state = 'failed', error = ?, sign_in_json = null, updated_at = ?
      where launch_id = ? and state = 'waiting_for_sign_in' and ${signInEndedSql}
    `).bind(SIGN_IN_NEVER_FINISHED, now, row.launch_id, now - SIGN_IN_WAIT_MS, now - CLOUD_SIGN_IN_END_GRACE_MS).run();
    if ((failed.meta?.changes ?? 0) !== 1) continue;
    ended += 1;
    logCloud("cloud.launch_sign_in_never_finished", { userId: row.user_id, launchId: row.launch_id, instanceId: row.instance_id });
    await failQueuedMessagesStatement(env, row.launch_id, SIGN_IN_NEVER_FINISHED, now).run();
    try {
      // A computer the person used meanwhile stays (a terminal, another chat): only the chat didn't start.
      if (await launchComputerInUse(env, row, now)) logCloud("cloud.launch_computer_kept", { launchId: row.launch_id, instanceId: row.instance_id, why: "sign_in" });
      else await deleteLaunchComputer(env, provider, row, now, { who: "launch_sign_in", reason: "launch_sign_in_never_finished" });
      const latest = await readLaunch(env, row.launch_id);
      if (latest && deps.onProgress) await deps.onProgress(recordOf(latest, now));
    } catch (error) {
      reportCloudFailure("cloud.launch_sign_in_end_failed", { launchId: row.launch_id, code: error instanceof CloudProviderError ? error.code : "unknown" });
    }
  }
  // A launch failed here whose computer is still on the account (a delete that
  // failed, a Worker that stopped between the claim and the delete, or a
  // computer that reported its own sign-in timeout): delete it, unless the
  // person used it. A computer kept for its use is noted once (`computer_used_at`, or its use in the sign-in
  // wait's free window, `sign_in_used_at`) and never read here again, so it never holds a place another needs.
  const left = (await env.DB.prepare(`
    select l.* from cloud_launches l join cloud_computers c on c.instance_id = l.instance_id and c.user_id = l.user_id
    where l.state = 'failed' and l.error in (?, ?, ?, ?) and l.computer_used_at is null and l.sign_in_used_at is null and c.deleted_at is null and c.mac_delete_after_save_at is null limit ?
  `).bind(JOIN_NEVER_FINISHED, SIGN_IN_NEVER_FINISHED, MAC_BOOT_NEVER_FINISHED, LEGACY_CLOUD_LAUNCH_SIGN_IN_TIMED_OUT, UNJOINED_PER_TICK).all<LaunchRow>()).results ?? [];
  for (const row of left) {
    if (await launchComputerInUse(env, row, now)) {
      logCloud("cloud.launch_computer_kept", { launchId: row.launch_id, instanceId: row.instance_id, why: "left" });
      continue;
    }
    const why = isSignInNeverFinished(row.error)
      ? { who: "launch_sign_in", reason: "launch_sign_in_never_finished" }
      : row.error === MAC_BOOT_NEVER_FINISHED
        ? { who: "launch_join", reason: "launch_mac_boot_failed" }
        : { who: "launch_join", reason: "launch_never_joined" };
    await deleteLaunchComputer(env, provider, row, now, why).catch((error: unknown) => {
      reportCloudFailure("cloud.launch_never_joined_end_failed", { launchId: row.launch_id, code: error instanceof CloudProviderError ? error.code : "unknown" });
    });
  }
  // A failed launch that continued a lane with no computer, before its agent
  // ran: the new computer took the lane (its adoption ended the lane's row
  // here) but never made it, so every later send would go to a computer
  // without the lane or its chat. Its computer goes, and the lane is kept
  // without one again, so the next send starts a new computer as before.
  const continued = (await env.DB.prepare(`
    select l.* from cloud_launches l join cloud_computers c on c.instance_id = l.instance_id and c.user_id = l.user_id
    where l.state = 'failed' and l.continue_chat_id is not null and l.lane_id is not null and l.computer_used_at is null and l.sign_in_used_at is null and c.deleted_at is null
      and not exists (
        select 1 from json_each(case when json_valid(l.stages_json) then l.stages_json else '[]' end)
        where json_extract(value, '$.id') = ? and coalesce(json_extract(value, '$.status'), 'pending') <> 'pending'
      )
    limit ?
  `).bind(AGENT_STAGE, UNJOINED_PER_TICK).all<LaunchRow>()).results ?? [];
  for (const row of continued) {
    try {
      // The person used it: it stays theirs, lane and all. The chat was never restored there (that runs once
      // the lane is ready), and a send to it still finds no computer by its own machine, so it starts a new
      // continue launch that restores it (`sendThroughLaunch` in chatMessages.ts).
      if (await launchComputerInUse(env, row, now)) {
        logCloud("cloud.launch_computer_kept", { launchId: row.launch_id, instanceId: row.instance_id, why: "continue" });
        continue;
      }
      const computer = await ownedComputer(env, row.user_id, row.instance_id!);
      if (!computer) continue;
      await markContinuedLaneKept(env, row, computer);
      await deleteComputer(env, provider, computer, { who: "launch_continue", reason: "launch_continue_failed" }, now);
      logCloud("cloud.launch_continue_failed_lane_kept", { userId: row.user_id, launchId: row.launch_id, instanceId: row.instance_id });
    } catch (error) {
      reportCloudFailure("cloud.launch_continue_failed_end_failed", { launchId: row.launch_id, code: error instanceof CloudProviderError ? error.code : "unknown" });
    }
  }
  // A person's start that made nothing: still `making`, no computer, and no
  // reservation or computer of its request left (the tick released it, or the
  // Worker stopped before reserving). Failed, so its card offers Retry instead
  // of "making" for a week.
  const unmade = (await env.DB.prepare(`
    select * from cloud_launches l
    where l.state = 'making' and l.instance_id is null and l.kind in ('chat', 'lane') and l.updated_at <= ?
      and not exists (select 1 from cloud_computers c where c.user_id = l.user_id and c.request_id = l.launch_id and c.deleted_at is null)
    limit ?
  `).bind(now - MADE_NOTHING_AFTER_MS, UNJOINED_PER_TICK).all<LaunchRow>()).results ?? [];
  for (const row of unmade) {
    // Claimed against the same rule: a start that reserved or linked a computer since this read is left alone.
    const failed = await env.DB.prepare(`
      update cloud_launches set state = 'failed', error = ?, updated_at = ?
      where launch_id = ? and state = 'making' and instance_id is null and updated_at <= ?
        and not exists (select 1 from cloud_computers c where c.user_id = cloud_launches.user_id and c.request_id = cloud_launches.launch_id and c.deleted_at is null)
    `).bind(LAUNCH_MADE_NOTHING, now, row.launch_id, now - MADE_NOTHING_AFTER_MS).run();
    if ((failed.meta?.changes ?? 0) !== 1) continue;
    ended += 1;
    logCloud("cloud.launch_made_nothing", { userId: row.user_id, launchId: row.launch_id });
    try {
      const latest = await readLaunch(env, row.launch_id);
      if (latest && deps.onProgress) await deps.onProgress(recordOf(latest, now));
    } catch (error) {
      reportCloudFailure("cloud.launch_made_nothing_follow_failed", { launchId: row.launch_id, code: error instanceof Error ? error.name : "unknown" });
    }
  }
  // A start cancelled before its computer was linked (the cancel found none
  // to delete): an adoption linked that computer since
  // (`lostStartLinkStatement`), and it goes now. Never one that joined: only a
  // computer with no machine key whose launch's join code was never used, and
  // never one the cancel kept for its use (`keptComputerId`) or a keep took
  // (`request_id` cleared; the link above matched it by `request_id`).
  const leftByCancel = (await env.DB.prepare(`
    select l.* from cloud_launches l join cloud_computers c on c.instance_id = l.instance_id and c.user_id = l.user_id
    where l.state = 'cancelled' and l.kind in ('chat', 'lane') and l.join_used_at is null and coalesce(l.error, '') <> ?
      and c.deleted_at is null and c.machine_key is null and c.mac_delete_after_save_at is null and c.request_id = l.launch_id
    limit ?
  `).bind(CLOUD_LAUNCH_CANCELLED_COMPUTER_KEPT, UNJOINED_PER_TICK).all<LaunchRow>()).results ?? [];
  for (const row of leftByCancel) {
    await deleteLaunchComputer(env, provider, row, now, CANCEL_DELETE, { owe: true }).catch((error: unknown) => {
      reportCloudFailure("cloud.launch_cancel_delete_failed", { launchId: row.launch_id, code: error instanceof CloudProviderError ? error.code : "unknown" });
    });
  }
  await deleteOwedComputers(env, provider, now).catch((error: unknown) => {
    reportCloudFailure("cloud.mac_delete_after_save_failed", { code: error instanceof Error ? error.name : "unknown" });
  });
  return ended;
}

/** The branch a continue launch named for its lane, from its stored request. */
function continuedBranchOf(row: LaunchRow): string | null {
  const request = parseJsonColumn<{ lane?: { existingBranch?: unknown } } | null>(row.request_json, null, { launchId: row.launch_id, column: "request_json" });
  const branch = request?.lane?.existingBranch;
  return typeof branch === "string" && branch.trim() ? branch.trim() : null;
}

/** Most launch records one tick deletes; the rest wait for the next. */
const EXPIRE_PER_TICK = 50;

/** Deletes launch records past `expires_at`, and their files. One indexed read when there are none. */
export async function expireCloudLaunches(env: CloudEnv, now = Date.now()): Promise<number> {
  const rows = (await env.DB.prepare("select launch_id, user_id from cloud_launches where expires_at < ? limit ?")
    .bind(now, EXPIRE_PER_TICK).all<Pick<LaunchRow, "launch_id" | "user_id">>()).results ?? [];
  if (rows.length === 0) return 0;
  const bucket = env.CLOUD_CHATS;
  for (const row of rows) {
    if (!bucket) break;
    // Every page: parallel uploads can leave more than the 10 a launch takes, and this is their only cleanup.
    let cursor: string | undefined;
    do {
      const listed = await bucket.list({ prefix: r2PrefixOf(row.user_id, row.launch_id), cursor, limit: 100 });
      if (listed.objects.length) await bucket.delete(listed.objects.map((object) => object.key));
      cursor = listed.truncated ? listed.cursor : undefined;
    } while (cursor);
  }
  await env.DB.batch(rows.flatMap((row) => [
    expiredLaunchMessagesStatement(env, row.launch_id, now),
    env.DB.prepare("delete from cloud_launches where launch_id = ? and expires_at < ?").bind(row.launch_id, now),
  ]));
  return rows.length;
}

/** Every launch of one account, for an account deletion. */
export async function deleteAccountLaunches(env: Pick<CloudEnv, "DB" | "CLOUD_CHATS">, userId: string): Promise<void> {
  const bucket = env.CLOUD_CHATS;
  if (bucket) {
    let cursor: string | undefined;
    do {
      const listed = await bucket.list({ prefix: `launches/${userId}/`, cursor, limit: 500 });
      if (listed.objects.length) await bucket.delete(listed.objects.map((object) => object.key));
      cursor = listed.truncated ? listed.cursor : undefined;
    } while (cursor);
  }
  await env.DB.batch([
    accountLaunchMessagesStatement(env, userId),
    env.DB.prepare("delete from cloud_launches where user_id = ?").bind(userId),
  ]);
}
