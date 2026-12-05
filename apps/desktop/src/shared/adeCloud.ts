import type {
  CloudAgentAlwaysAllowOs,
  CloudAgentAlwaysAllowRule,
  CloudAgentAlwaysAllowScope,
  CloudComputerAction,
  CloudComputerOs,
  CloudMacState,
  CloudAccountState,
  CloudCatalog,
  CloudComputerActivityReport,
  CloudComputerLimitDetail,
  CloudComputerLimitLane,
  CloudComputerStatus,
  CloudDiskRefusalReason,
  CloudNextPlan,
  CloudDiskUsage,
  CloudDiskUsageItem,
  CloudDiskUsageKind,
  CloudDiskUsageReport,
  CloudIdleCleanupEntry,
  CloudIgnoredFiles,
  CloudLaneWork,
  CloudHoursState,
  CloudPaidPlanId,
  CloudPlanChangeTiming,
  CloudPlanCleanup,
  CloudPlanCleanupComputer,
  CloudPlanCleanupDone,
  CloudPlanCleanupPick,
  CloudPlanFacts,
  CloudPlanId,
  CloudSustainedCpuReport,
  CloudTimedWakesCancelled,
} from "../../../account-directory/src/cloud/contract";
import { CLOUD_ALWAYS_ALLOW_MAX_RULES, CLOUD_INVITE_REFUSAL_REASONS, CLOUD_PLAN_SENTENCE_NAMES, CLOUD_SMALL_UNLIMITED_SENTENCE, formatCloudCents } from "../../../account-directory/src/cloud/contract";
import { normalizeGitRemoteIdentity } from "./crossMachineHandoff";
import { cloudCatalog } from "../../../account-directory/src/cloud/plans";
import { CLOUD_CREDIT_WORDS, cloudUnitWords, formatCloudHours, type CloudUnitWords } from "./cloudUnitWords";
import type {
  CloudEarnedHours,
  CloudFreePlan,
  CloudFreePlanGithub,
  CloudFreePlanGithubState,
  CloudFreePlanState,
  CloudFreeUnlockResult,
  CloudInviteRedeemResult,
  CloudInviteRefusalReason,
  CloudReferralSummary,
} from "../../../account-directory/src/cloud/contract";
import { BRAND } from "./brand";
import { displayLegacyDefaultName } from "./legacyDefaultNames";
export {
  CLOUD_ALWAYS_ALLOW_MAX_RULES,
  CLOUD_INVITE_REFUSAL_REASONS,
  CLOUD_REFERRAL_ENTER_DAYS,
  CLOUD_REFERRAL_REWARD_LIMIT,
  CLOUD_REFERRAL_REWARD_MILLI,
  CLOUD_FREE_GITHUB_MIN_AGE_DAYS,
  cloudFreeGithubSentence,
  cloudFreePlanRefusedSentence,
  formatCloudFreeGithubDay,
  cloudInviteLink,
  parseCloudInviteCode,
} from "../../../account-directory/src/cloud/contract";
/** A running DAEX Cloud Mac's screen (`POST /cloud/instances/:id/mac-view`); a server-made link for this account alone. */
export type { CloudMacViewLink, CloudMacViewRequest } from "../../../account-directory/src/cloud/contract";
export type { CloudEarnedHours, CloudFreePlan, CloudFreePlanGithub, CloudFreePlanGithubState, CloudFreePlanState, CloudFreeUnlockResult, CloudInviteRedeemResult, CloudInviteRefusalReason, CloudReferralSummary, CloudSustainedCpuReport };
/** Sponsored cards on Free-plan ADE Cloud chats (`gravity.ts`): the account server decides every one. */
export type {
  CloudSponsoredAd,
  CloudAdProofAnswer,
  CloudAdSentRequest,
  CloudAdStartedRequest,
  CloudAdsState,
  CloudComputerPrice,
  CloudFullPriceReason,
  CloudPrice,
  CloudPricingState,
  CloudSponsoredAdAnswer,
  CloudSponsoredAdRequest,
  CloudSponsoredCardRules,
  CloudSponsoredChoice,
  CloudSponsoredConsent,
  CloudSponsoredDevice,
  CloudSponsoredFormat,
  CloudSponsoredGravityAd,
  CloudSponsoredHideRequest,
  CloudSponsoredIndexAnswer,
  CloudSponsoredIndexRequest,
  CloudSponsoredMessage,
  CloudSponsoredNoAdReason,
  CloudSponsoredPick,
  CloudSponsoredRenderer,
  CloudSponsoredRouted,
  CloudSponsoredSeenRequest,
  CloudSponsoredState,
  CloudSponsoredSurface,
} from "../../../account-directory/src/cloud/contract";
/** ADE Free Models (`freeModels.ts`): Gravity's models, paid for by the cards in their chats, on any plan and machine. */
export type {
  CloudFreeModelsConsentRequest,
  CloudFreeModelsErrorCode,
  CloudFreeModelsLock,
  CloudFreeModelsSeenRequest,
  CloudFreeModelsState,
  CloudFreeModelsThrottle,
} from "../../../account-directory/src/cloud/contract";
export { CLOUD_SPONSORED_MESSAGE_MAX_CHARS, CLOUD_SPONSORED_NEED_MAX_CHARS, isGravityUrl } from "../../../account-directory/src/cloud/contract";
/**
 * The server refused an ads answer with a reason the person reads (its hourly
 * limit, a country without ads, a yes that needs its second confirm): an
 * answer, not a failure. Crosses IPC as a value, since an error's code does not.
 */
export type CloudSponsoredRefusal = { refused: true; message: string };
/** The shared sentences for a cheaper plan's limits and cancelled timed wakes (the server's emails say the same). */
export { overPlanLimitsSentence, planCleanupDoneSentence, planCleanupSentence, timedWakesCancelledSentence } from "../../../account-directory/src/cloud/contract";
/** Pricing v2's shared sentences and codes (`docs/features/ade-cloud/README.md`): every surface says the same. */
export {
  CLOUD_COMPUTER_LIMIT_CODE,
  CLOUD_CREDIT_UNIT_SENTENCE,
  CLOUD_OUTSIDE_AGENT_FREE_CODE,
  CLOUD_OUTSIDE_AGENT_FREE_MESSAGE,
  CLOUD_SMALL_FAIR_USE_SENTENCE,
  CLOUD_SMALL_UNLIMITED_SENTENCE,
  cloudComputersPhrase,
  computerLimitSentence,
} from "../../../account-directory/src/cloud/contract";
export type { CloudComputerLimitDetail, CloudComputerLimitLane, CloudDiskRefusalReason, CloudNextPlan };
/** The idle cleanup's shared sentences (the server's emails say the same). */
export {
  CLOUD_BACKUP_NOT_SAVED_SENTENCE,
  CLOUD_IGNORED_FILES_MAX_PATHS,
  idleCleanupSaveSentence,
  idleCleanupWhen,
  ignoredFilesList,
  ignoredFilesSentence,
  idleHeldWords,
} from "../../../account-directory/src/cloud/contract";
export type { CloudIdleHeldKind, CloudIdleHeldWords } from "../../../account-directory/src/cloud/contract";

export { formatCloudCents };
/** The disk-grow rules live in `cloudDiskGrowRules.ts`. */
export { cloudDiskGrowFit, cloudDiskGrowPlan } from "./cloudDiskGrowRules";
export type { CloudDiskGrowFit, CloudDiskGrowPlan } from "./cloudDiskGrowRules";
/** The computer limit and outside agents live in `cloudComputerLimit.ts`. */
export {
  cloudAccountComputers,
  cloudComputerLimitDetailOf,
  cloudComputerLimitReached,
  cloudComputerLimitTitle,
  cloudComputerLimitUpgradeLabel,
  cloudOutsideAgentsAllowed,
  cloudPlanComputerLimitOf,
  readCloudComputerLimitDetail,
  readCloudNextPlan,
} from "./cloudComputerLimit";

/**
 * Stamped on every ADE Cloud approval card (`providerMetadata`). Only the
 * person answers one: the card is the consent to spend hours, delete a
 * computer or clear its caches, so an agent's answer is refused
 * (`isUserOnlyConsentCard`).
 */
export const ADE_CLOUD_APPROVAL_METADATA_KEY = "adeCloudApproval" as const;

/**
 * `cloud` actions whose own approval gate (`cloudAgentActions.ts`) checks
 * limits, saved always-allow rules, or shows a chat approval card. Shared by
 * the RPC server and the scout `runMachineAction` tool so neither skips
 * approval and neither asks the person twice for the same action.
 */
export const CLOUD_SELF_APPROVED_ACTIONS: ReadonlySet<string> = new Set([
  "create", "resize", "update", "copy", "move", "delete", "set_limits", "wake",
  "lane_launch", "lane_start", "lane_delete", "lane_free",
  "clear_caches", "saved_chat_delete", "session_delete", "backup_forget", "job_cancel",
]);

/**
 * ADE Cloud: Linux machines ADE runs for the person, each with ADE's brain as
 * its main process, signed in to their account, and listed with their other
 * computers.
 *
 * Everything here is account-level: it acts on the account's cloud machines,
 * not on any lane, chat or machine.
 *
 * The sign-ins for cloud machines live in cloudSignIns.ts.
 */

/** The own-provider card in Settings: layout only until a provider is wired to it. */
export const BRING_YOUR_OWN_CLOUD_ENABLED = false;

/** What the person picks: a sandboxed box, or a full VM. */
export type CloudMachineKind = "box" | "vm";

export type CloudShapeId = "2x4" | "4x8" | "4x16" | "4x32";

/** A box's size as the provider reports it: vCPUs, and memory and disk in GB. */
export type CloudResources = { cpu: number; memoryGb: number; diskGb: number };

export type CloudShape = {
  id: CloudShapeId;
  /** The size's name, shown everywhere a person picks one. */
  label: string;
  cpu: number;
  memoryGb: number;
};

const CLOUD_SHAPE_BY_ID: Record<CloudShapeId, CloudShape> = {
  "2x4": { id: "2x4", label: "Small", cpu: 2, memoryGb: 4 },
  "4x8": { id: "4x8", label: "Medium", cpu: 4, memoryGb: 8 },
  "4x16": { id: "4x16", label: "Large", cpu: 4, memoryGb: 16 },
  "4x32": { id: "4x32", label: "X-Large", cpu: 4, memoryGb: 32 },
};

/** Smallest first. */
export const CLOUD_SHAPES: readonly CloudShape[] = Object.values(CLOUD_SHAPE_BY_ID);

/** The shape for an id from anywhere (a caller, a saved setting), or null when it is none. */
export function cloudShape(id: string | null | undefined): CloudShape | null {
  return CLOUD_SHAPES.find((shape) => shape.id === id) ?? null;
}

/** The shape for an id already known to be one. */
export function cloudShapeById(id: CloudShapeId): CloudShape {
  return CLOUD_SHAPE_BY_ID[id];
}

export function isCloudMachineKind(value: unknown): value is CloudMachineKind {
  return value === "box" || value === "vm";
}

/** the provider's `type` for each kind. */
export function cloudInstanceType(kind: CloudMachineKind): "default" | "vm" {
  return kind === "vm" ? "vm" : "default";
}

export const CLOUD_FULL_COMPUTER_LABEL = "Full computer (Android, Docker)";

/** "full computer" or "standard computer": what a person calls each kind. */
export function cloudKindLabel(kind: CloudMachineKind): string {
  return kind === "vm" ? "full computer" : "standard computer";
}

/**
 * The server's sizes and plans (`GET /cloud/account`) for a surface that has
 * no account yet: the server's own catalog code, with only what every server
 * sells (Pro and Max are offered only when the server sends them). No client
 * keeps numbers of its own; everything else reads the answer.
 */
const CLOUD_CATALOG_FALLBACK: CloudCatalog = cloudCatalog({ pro: false, max: false });

/**
 * The sizes and plans the server answers with, or the fallback until the
 * account has loaded. Nothing is added that the server didn't send: a server
 * before Pro has no `plus` or `pro`, and its `paid` plan gets only its own
 * price (`paidPriceUsd`) filled in.
 */
export function cloudCatalogOf(account: Pick<CloudAccountState, "catalog"> | null | undefined): CloudCatalog {
  const catalog = account?.catalog;
  if (!catalog) return CLOUD_CATALOG_FALLBACK;
  return {
    ...catalog,
    plans: {
      ...catalog.plans,
      free: { ...catalog.plans.free, priceUsd: catalog.plans.free.priceUsd ?? 0 },
      paid: { ...catalog.plans.paid, priceUsd: catalog.plans.paid.priceUsd ?? catalog.paidPriceUsd },
    },
  };
}

/** True when the server sells Plus and Pro (and so takes `{ plan }` at checkout). */
export function cloudCatalogHasPro(catalog: CloudCatalog): catalog is CloudCatalog & { plans: { plus: CloudPlanFacts; pro: CloudPlanFacts } } {
  return catalog.plans.plus != null && catalog.plans.pro != null;
}

/** True when the server sells Max too (it sends Max's facts only once its price is set). */
export function cloudCatalogHasMax(catalog: CloudCatalog): catalog is CloudCatalog & { plans: { plus: CloudPlanFacts; pro: CloudPlanFacts; max: CloudPlanFacts } } {
  return cloudCatalogHasPro(catalog) && catalog.plans.max != null;
}

const PAID_PLAN_IDS: readonly CloudPaidPlanId[] = ["plus", "pro", "max"];
export const isPaidPlanId = (value: unknown): value is CloudPaidPlanId => (PAID_PLAN_IDS as readonly unknown[]).includes(value);

/** Which plan the account has: `plus` for a paid account from a server that predates Pro, or one naming a plan this build doesn't know. */
export function cloudPlanIdOf(account: Pick<CloudAccountState, "plan" | "planId">): CloudPlanId {
  if (account.planId === "free" || isPaidPlanId(account.planId)) return account.planId;
  return account.plan === "paid" ? "plus" : "free";
}

/** The facts of the account's plan, from what the server sent: a server before Pro has only `free` and `paid`. */
export function cloudPlanFactsOf(account: Pick<CloudAccountState, "plan" | "planId">, catalog: CloudCatalog): CloudPlanFacts {
  const byId = isPaidPlanId(account.planId) ? catalog.plans[account.planId] : undefined;
  return byId ?? catalog.plans[account.plan];
}

/** "Free", "Plus", "Pro" or "Max"; a paid account on a server before Pro keeps its old name, "$5 plan". */
export function cloudPlanLabelOf(account: Pick<CloudAccountState, "plan" | "planId">, catalog: CloudCatalog): string {
  if (isPaidPlanId(account.planId)) return CLOUD_PLAN_LABELS[account.planId];
  return account.plan === "paid" ? `$${catalog.paidPriceUsd} plan` : CLOUD_PLAN_LABELS.free;
}

/**
 * What one extra hour costs on `planId`, in cents, or null when it has none
 * (the free plan). A server before per-plan prices sends one price for all.
 */
export function cloudExtraHourCentsOf(planId: CloudPlanId, catalog: CloudCatalog): number | null {
  if (planId === "free") return null;
  const own = catalog.plans[planId]?.extraHourCents;
  return own === undefined ? catalog.extraHourCents : own;
}

/** "2¢", "1.5¢": an extra hour's price as people read it. */
export const formatCloudCentsPerHour = (cents: number): string => `${Number(cents.toFixed(2))}¢`;
/** "2.5¢": an extra iPhone minute's price as people read it. */
export const formatCloudCentsPerMinute = (cents: number): string => `${Number(cents.toFixed(2))}¢`;

export const CLOUD_PLAN_LABELS: Readonly<Record<CloudPlanId, string>> = { free: "Free", plus: "Plus", pro: "Pro", max: "Max" };
/** Plan order, cheapest first: whether a move between two plans is up or down. */
export const CLOUD_PLAN_RANK: Readonly<Record<CloudPlanId, number>> = { free: 0, plus: 1, pro: 2, max: 3 };

/**
 * Hours of the plan this size uses per hour awake (Medium-hours since Pricing
 * v2: Medium 1, Large 2.5, X-Large 4), from the catalog. 0 for Small, which
 * never uses hours.
 */
export function cloudHoursRate(kind: CloudMachineKind, shape: CloudShapeId, catalog: CloudCatalog = CLOUD_CATALOG_FALLBACK): number {
  const { cpu, memoryGb } = cloudShapeById(shape);
  const type = cloudInstanceType(kind);
  const size = catalog.sizes.find((entry) => entry.type === type && entry.cpu === cpu && entry.memoryGb === memoryGb);
  return (size?.multiplierMilli ?? 1000) / 1000;
}

/**
 * "uses no credits" for Small, "uses 2.5 credits an hour" for the rest: a size's
 * rate in words, never a multiplier, lowercase to sit inside a sentence
 * (`capitalizeCloudPhrase` where it starts one). Where the account's hours
 * are known, surfaces say how long they last instead (`cloudTierHoursAt`).
 */
export function formatCloudHoursRate(rate: number, words: CloudUnitWords = CLOUD_CREDIT_WORDS): string {
  return words.rate(rate);
}

/** A lowercase phrase as the start of a sentence: "Uses 2.5 credits an hour". */
export function capitalizeCloudPhrase(phrase: string): string {
  return phrase.charAt(0).toUpperCase() + phrase.slice(1);
}

/** What a size uses of the plan, as one sentence for approval cards: Small never uses credits. */
export function describeCloudHoursUse(kind: CloudMachineKind, shape: CloudShapeId, catalog?: CloudCatalog, words: CloudUnitWords = CLOUD_CREDIT_WORDS): string {
  const rate = cloudHoursRate(kind, shape, catalog);
  if (!(rate > 0)) return `Small computers never use your ${words.noun}.`;
  return `It uses about ${words.count(rate)} for each hour it's awake, and none while it sleeps.`;
}

/**
 * Small's hours rate on this account's catalog, in thousandths of a
 * Medium-hour. 0 (unlimited) except on Free while the server's
 * `smallNeedsCards` rule is on and sponsored cards are off: then the catalog
 * rates it above 0. Read it from the account's catalog, never assume 0.
 */
export function cloudSmallRateMilli(catalog: Pick<CloudCatalog, "sizes">): number {
  const small = catalog.sizes.find((size) => size.tier === "small")
    ?? catalog.sizes.find((size) => size.type === "default" && size.cpu === 2 && size.memoryGb === 4);
  return Math.max(0, small?.multiplierMilli ?? 0);
}

/** Whether this account's Small computers use its hours (`cloudSmallRateMilli` above 0). */
export function cloudSmallUsesHours(catalog: Pick<CloudCatalog, "sizes">): boolean {
  return cloudSmallRateMilli(catalog) > 0;
}

/**
 * Small's line for this account: "Unlimited Small computers. They never use
 * your credits." or, when its Small uses credits, "Small computers use half a
 * credit for each hour awake."
 */
export function cloudSmallHoursSentence(catalog: Pick<CloudCatalog, "sizes">, words: CloudUnitWords = CLOUD_CREDIT_WORDS): string {
  const rate = cloudSmallRateMilli(catalog) / 1000;
  if (!(rate > 0)) return CLOUD_SMALL_UNLIMITED_SENTENCE;
  const uses = rate * words.scale === 0.5 ? "half a credit" : words.count(rate);
  // Pricing v3: Free's Small is free with ads (its ad rate is 0) and has the full rate with none.
  const small = catalog.sizes.find((size) => size.tier === "small");
  if (small?.adMultiplierMilli === 0) return `Small computers are free with ads, and use ${uses} for each hour awake with no ads.`;
  return `Small computers use ${uses} for each hour awake.`;
}

/** Android needs a full computer of Medium or bigger. */
export function cloudShapeRunsAndroid(shape: CloudShapeId): boolean {
  return shape !== "2x4";
}

/** The shape with this CPU count and memory (what a box sees from inside), or null. */
export function cloudShapeForResources(cpu: number, memoryBytes: number): CloudShape | null {
  const memoryGb = Math.round(memoryBytes / 1024 ** 3);
  return CLOUD_SHAPES.find((shape) => shape.cpu === cpu && shape.memoryGb === memoryGb) ?? null;
}

/** The smallest full computer that runs the Android emulator. */
const CLOUD_ANDROID_VM_SHAPE = cloudShapeById("4x8");

/** The full computer a computer of this size moves to for Android: Medium, or its own size when bigger. */
export function cloudAndroidVmShape(boxShape: CloudShape | null): CloudShape {
  return boxShape && CLOUD_SHAPES.indexOf(boxShape) > CLOUD_SHAPES.indexOf(CLOUD_ANDROID_VM_SHAPE)
    ? boxShape
    : CLOUD_ANDROID_VM_SHAPE;
}

/**
 * Whether this cloud computer runs the Android emulator: a full computer of
 * Medium or bigger. A full computer whose size ADE can't tell counts as one
 * that does, so nothing claims what ADE doesn't know.
 */
export function cloudMachineRunsAndroid(machine: Pick<CloudMachine, "type" | "shapeId">): boolean {
  if (machine.type !== "vm") return false;
  return machine.shapeId ? cloudShapeRunsAndroid(machine.shapeId) : true;
}

/**
 * What the size picker calls a full computer of this shape (`cloudTiers`:
 * Large is a full 4 CPU / 8 GB, X-Large a full 4 / 16). The shape's own label
 * names the standard computer of that shape.
 */
export function cloudFullComputerSizeLabel(shape: CloudShape): string {
  if (shape.id === "4x8") return "Large";
  if (shape.id === "4x16") return "X-Large";
  return shape.label;
}

/**
 * The first half of {@link cloudAndroidNeedsVmMessage}: that this computer
 * can't run the emulator, that a full computer (Large or X-Large) can, and
 * what that uses in credits. `kind` is what this computer is now.
 */
export function cloudAndroidNeedsVmCost(boxShape: CloudShape | null, kind: CloudMachineKind = "box"): string {
  const vmShape = cloudAndroidVmShape(boxShape);
  const rate = cloudHoursRate("vm", vmShape.id);
  const boxRate = boxShape ? cloudHoursRate(kind, boxShape.id) : null;
  const more = boxRate == null ? "" : boxRate > 0 ? `, about ${(rate - boxRate).toFixed(1).replace(/\.0$/, "")} more than this computer` : "; this Small computer uses none";
  return "This computer can't run the Android emulator. A full computer can (Large or X-Large). "
    + `A ${cloudFullComputerSizeLabel(vmShape)} full computer uses about ${rate} credits for each hour it's awake${more}.`;
}

/**
 * Why a computer can't run the Android emulator, in plain words for the
 * person: a full computer can, what that uses in hours, and what happens to
 * this one. The agent's next steps are in the `ade-android` and `ade-cloud` skills.
 */
export function cloudAndroidNeedsVmMessage(boxShape: CloudShape | null): string {
  return `${cloudAndroidNeedsVmCost(boxShape)} `
    + `${BRAND.NAME} can start a new lane on this lane's pushed branch with a full computer of that size and continue the task there. `
    + "This computer stays, and you can delete it later.";
}

/** ADE Cloud's state, as Settings and the machine picker read it. */
export type CloudStatus = {
  connected: boolean;
  /** This computer isn't signed in to ADE, so nothing is known about the account. */
  signedOut: boolean;
  /** Every machine on the account, asleep and stopped ones included. */
  instanceCount: number | null;
  /** The machines awake right now. */
  runningCount: number | null;
  /** Set when ADE Cloud refused this account or could not be reached. */
  error: string | null;
};

export type CloudCreateMachineArgs = {
  kind: CloudMachineKind;
  shape: CloudShapeId;
  /** The name the machine gets in ADE and on ADE Cloud. */
  name: string;
};

export type CloudCreateStage =
  | "creating"
  | "waiting_for_brain"
  | "signing_in"
  | "confirm_in_window"
  /** No window here: the person approves from `approvalUrl` (the phone, any signed-in browser). */
  | "approve_elsewhere"
  | "joining"
  | "done"
  | "failed";

export type CloudCreateMachineResult = {
  instanceId: string;
  /** The box's ADE machine key, once it signed in; the picker connects to it. */
  machineKey: string | null;
  name: string;
  /**
   * Whether its account row was ready to connect before ADE stopped waiting.
   * False: the box is signed in but still starting; the picker keeps watching
   * the account list for it and connects when its row is ready.
   */
  joined: boolean;
  /** Whether the account row took the chosen name. */
  renamed: boolean;
};

/** How long the picker keeps watching for a box that signed in but wasn't ready to connect yet. */
export const CLOUD_JOIN_WATCH_MS = 5 * 60_000;

/**
 * How long a start waits for a woken cloud computer's ADE to come online and
 * take work. the provider answers a wake in about a second; ADE's own
 * reconnect after a long sleep takes longer.
 */
export const CLOUD_WAKE_WAIT_MS = 120_000;

/** The line for a box that signed in but whose row wasn't ready to connect yet. */
export function cloudStillStartingMessage(name: string): string {
  return `${name} is still starting. It will appear under Your computers; ${BRAND.NAME} will connect when it's ready.`;
}

/**
 * A create runs for minutes, longer than any IPC call may wait, so starting
 * one returns at once and the rest arrives as these events. The last one is
 * `done` (with `result`) or `failed` (with `error`).
 */
export type CloudCreateProgress = {
  /** The id the renderer gave this create, so one dialog follows its own. */
  requestId: string;
  stage: CloudCreateStage;
  /** One plain line for the dialog. */
  message: string;
  instanceId?: string;
  /** With `approve_elsewhere`: the sign-in link the person opens to let the machine join. */
  approvalUrl?: string;
  result?: CloudCreateMachineResult;
  error?: string;
};

/**
 * A box as the machine list shows it. `asleep` and `stopped` use no hours;
 * `starting` covers provisioning, waking, restarting and a resize or update
 * in flight.
 */
export type CloudMachineState = "running" | "asleep" | "starting" | "stopping" | "stopped" | "deleting" | "error";

export function cloudMachineState(status: string): CloudMachineState {
  switch (status) {
    case "running":
      return "running";
    case "sleeping":
      return "asleep";
    case "provisioning":
    case "starting":
    case "waking":
    case "restarting":
    case "updating":
      return "starting";
    case "stopping":
      return "stopping";
    case "stopped":
      return "stopped";
    case "deleting":
    case "deleted":
      return "deleting";
    default:
      return "error";
  }
}

const CLOUD_AWAKE_STATUSES = new Set(["provisioning", "running", "starting", "restarting", "updating", "waking"]);

/** Whether the machine is awake: everything not asleep or stopped. */
export function cloudStatusAwake(status: string): boolean {
  return CLOUD_AWAKE_STATUSES.has(status);
}

/**
 * Asleep or stopped, or on its way to or from that: the box can't answer by
 * design, and wakes when it is used.
 */
export function cloudMachineResting(state: CloudMachineState): boolean {
  return state === "asleep" || state === "stopped" || state === "starting" || state === "stopping";
}

/** Whether the provider is moving the box between states (worth a quick re-read). */
export function cloudMachineSettling(state: CloudMachineState): boolean {
  return state === "starting" || state === "stopping" || state === "deleting";
}

/** What the person calls the instance type. */
export type CloudMachineType = "box" | "vm" | "performance";

export function cloudMachineType(type: string | null): CloudMachineType {
  if (type === "vm") return "vm";
  if (type === "performance") return "performance";
  return "box";
}

/** One cloud box that ADE made (or that is signed in to the account), for the machine list. */
export type CloudMachine = {
  instanceId: string;
  /** ADE sets this to the machine's name at create. */
  name: string | null;
  /** the provider's own status word, for logs and the tooltip. */
  status: string;
  state: CloudMachineState;
  type: CloudMachineType;
  resources: CloudResources | null;
  /** The size ADE offers this shape as, when it is one of them. */
  shapeId: CloudShapeId | null;
  region: string | null;
  /** Hours of the plan it uses per hour awake (0 for Small, `cloudHoursRate`). Null at a size ADE doesn't offer. */
  hoursRate: number | null;
  /** Suspended for non-payment (the provider's `past_due`). */
  pastDue: boolean;
  /** the provider's reason for the last failed lifecycle action. */
  failure: string | null;
  /**
   * The server's sentence for a computer it can't wake or send to now
   * (`statusReason.code` `computer_unavailable`, e.g. a Mac the switch no
   * longer reaches). It reads as stopped; every wake and send is refused.
   */
  unavailable?: string;
  /** The box's ADE machine (account row), when ADE recorded it on the box. */
  machineKey: string | null;
  /**
   * ADE made it (its create tags, or a recorded machine key). The list shows
   * these, and any other box only when an account row matches it.
   */
  createdAtMs: number | null;
  /** How the box sleeps when nothing runs on it (see `CloudSleepPolicy`). */
  sleep: CloudSleepPolicy;
  /** A plain sentence when its disk is full and can't grow, or null. */
  diskFull: string | null;
  /** How it keeps its image and ADE current. Absent from servers before updates. */
  update?: CloudMachineUpdate | null;
  /** When it last did work (its own report), else when it was last awake; null when unknown. */
  lastActiveAtMs?: number | null;
  /** While it runs: when this stretch awake began (the server's record); null while it rests or unknown. */
  awakeSinceMs?: number | null;
  /** What uses its disk, as it last measured itself while awake; null before its first measure. */
  diskUsage?: CloudDiskUsage | null;
  /** Its lane's work as it last read it while awake (unpushed, the pull request); null before its first report. */
  laneWork?: CloudLaneWork | null;
  /** The files git ignores on it, as it last read them: a delete loses them. Null before its first read. */
  ignoredFiles?: CloudIgnoredFiles | null;
  /** What runs it (`CloudInstance.os`); absent is Linux. */
  os?: CloudComputerOs;
  /** A DAEX Cloud Mac's own state (queue, start, drive); null on Linux. */
  mac?: CloudMacState | null;
  /** What the server refuses on it (`CloudInstance.unsupported`): hide those controls. */
  unsupported?: CloudComputerAction[];
  /**
   * What it used this billing period (`CloudInstance.usedMilli`), in the
   * server's units; worded with `CloudUnitWords.milli`. Absent from an older server.
   */
  usedMilli?: number | null;
};

/**
 * A cloud computer updates itself (the server's `updates.ts`): when it is idle
 * or asleep, never while work runs, onto its channel's image.
 */
export type CloudMachineUpdate = {
  channel: "stable" | "beta";
  /** The image it runs and the one its channel is on (`ade@N`). */
  image: string | null;
  target: string | null;
  /**
   * Its channel's automatic updates are on, so it updates itself. False when
   * the channel is `off`: it then keeps the ordinary Update button.
   */
  auto: boolean;
  /** `auto`: settled, it updates itself when idle. */
  state: "auto" | "updating" | "failed";
  /** Why the last update failed, one plain sentence; null unless `failed`. */
  error: string | null;
  updatedAtMs: number | null;
};

/**
 * A cloud computer that updates itself: its server reports updates and its
 * channel's automatic updates are on. Such a computer shows `cloudUpdateLine`
 * instead of an Update button and never counts as behind.
 */
export function cloudMachineSelfUpdating(box: Pick<CloudMachine, "update"> | null | undefined): boolean {
  return box?.update?.auto === true;
}

/**
 * The machine keys of the cloud computers that update themselves, from a
 * cloud list. A machine's connection names it by this key (its color key).
 */
export function selfUpdatingCloudMachineKeys(result: CloudMachinesResult | null | undefined): Set<string> {
  if (result?.state !== "ok") return new Set();
  return new Set(result.machines.flatMap((box) => (box.machineKey && cloudMachineSelfUpdating(box) ? [box.machineKey] : [])));
}

/**
 * The one line a cloud computer shows where another machine has an Update
 * button. `retry`: the line offers the person's own update again.
 */
export function cloudUpdateLine(update: CloudMachineUpdate | null | undefined): { text: string; tone: "muted" | "busy" | "error"; retry: boolean } {
  if (update?.state === "updating") return { text: "Updating…", tone: "busy", retry: false };
  if (update?.state === "failed") {
    const reason = update.error?.trim().replace(/\.$/, "") ?? "";
    return {
      text: reason ? `Update failed: ${reason.charAt(0).toLowerCase()}${reason.slice(1)}.` : "Update failed.",
      tone: "error",
      retry: true,
    };
  }
  return { text: "Updates itself when idle", tone: "muted", retry: false };
}

/*
 * Sleep. the provider puts a box to sleep once nothing has reached its URLs for
 * the idle timeout; ADE's brain on the box requests the box's own wake URL
 * while a chat, a command or a setup runs, so a working box never sleeps
 * (apps/ade-cli/src/services/power/cloudKeepAwake.ts). ADE turns the provider's
 * sleep on only once that brain is there.
 */

/** The port ADE's wake URL routes to. Nothing listens on it: the provider answers 502, which still counts as traffic and wakes the box. */
export const CLOUD_WAKE_PORT = 7337;
export const CLOUD_WAKE_PORT_LABEL = "ADE wake";
/** A computer sleeps 3 minutes after its last activity (`cloudKeepAwake`); the provider's own timer, at its 5-minute floor, is the backstop. */
export const CLOUD_BACKSTOP_SLEEP_MINUTES = 5;
/** The chat whose agent made a machine (create, copy, move): only that chat's unattended agent may delete it. */
export const CLOUD_MADE_BY_CHAT_METADATA = "ade_made_by_chat";
/**
 * Which kind of agent made a machine (`chat`, `automation`, `mcp`), also with
 * no chat: the agents' daily limit counts it from the account's list, so it
 * holds across restarts and brains. A person's own make carries neither key.
 */
export const CLOUD_MADE_BY_AGENT_METADATA = "ade_made_by_agent";
export type CloudAgentMaker = "chat" | "automation" | "mcp";

/** The made-by keys for a new machine's metadata; empty for a person's own make. */
export function cloudMadeByMetadata(made: { madeByChat?: string | null; madeByAgent?: CloudAgentMaker | null }): Record<string, string> {
  return {
    ...(made.madeByChat ? { [CLOUD_MADE_BY_CHAT_METADATA]: made.madeByChat } : {}),
    ...(made.madeByAgent ? { [CLOUD_MADE_BY_AGENT_METADATA]: made.madeByAgent } : {}),
  };
}

/**
 * Set by the computer's brain when its disk is full and can't grow:
 * `free_limit` or `account_limit`. Builds before plans read only this one.
 */
export const CLOUD_DISK_FULL_METADATA = "ade_disk_full";
export type CloudDiskFullReason = "free_limit" | "account_limit";
/** The server's exact reason (`CloudDiskRefusalReason`), written next to `ade_disk_full` by newer computers. */
export const CLOUD_DISK_FULL_REASON_METADATA = "ade_disk_full_reason";

/** The older key's value for an exact reason, so builds before plans still say something. */
export function cloudDiskFullLegacyReason(reason: string): CloudDiskFullReason {
  return reason === "plan_disk" ? "free_limit" : "account_limit";
}

/**
 * What a person reads on a computer whose disk is full and can't grow, or
 * null. The exact reason wins over the older one; a reason this build
 * doesn't know still gets a plain sentence.
 */
export function cloudDiskFullMessage(
  reason: string | null | undefined,
  exactReason?: string | null,
): string | null {
  const wayOut = cloudDiskGrowRefusedWayOut(reason, exactReason);
  return wayOut ? `This computer's disk is full. ${wayOut}` : null;
}

/**
 * Why a cloud computer's disk can't grow and the way out, without the "disk
 * is full" head (the chat's refusal and the card each say that their own
 * way), or null with no reason. The exact reason wins over the older one.
 */
export function cloudDiskGrowRefusedWayOut(
  reason: string | null | undefined,
  exactReason?: string | null,
): string | null {
  // There is no plan or account disk: a size's own disk maximum
  // (`tier_limit`) stops a grow, or ADE Cloud can't grow disks right now.
  const value = exactReason || reason;
  if (!value) return null;
  if (value === "tier_limit") return "This size can't have a bigger disk. Move it to a bigger size.";
  if (value === "unavailable") return `${BRAND.CLOUD_NAME} can't grow it right now.`;
  return "Free up space on it, or move it to a bigger size.";
}

/**
 * - `auto`: sleeps a few minutes after nothing runs on it.
 * - `pending`: ADE has not turned sleep on yet: the box's ADE predates it, or
 *   ADE has not reached the box since. It sleeps only when someone sleeps it.
 */
export type CloudSleepPolicy =
  | { state: "auto" }
  | { state: "pending" };

/** Waking the box behind an account machine for use (`wakeCloudMachineForUse`). */
export type CloudWakeForUseResult =
  | { state: "woken"; instanceId: string; wakeMs: number }
  | { state: "awake"; instanceId: string }
  | { state: "not_cloud" }
  /** `code`: the server's refusal code (`CLOUD_REFUSAL_CODES`) when it sent one; `message` is its sentence. */
  | { state: "refused"; message: string; code?: string | null };

/** "Sleeps when idle" / "Sleeps once ADE on it updates". */
export function describeCloudSleepPolicy(policy: CloudSleepPolicy): string {
  return policy.state === "auto" ? "Sleeps when idle" : `Sleeps once ${BRAND.NAME} on it updates`;
}

/**
 * What an unattended agent (a full-auto chat, an automation run) may spend
 * without asking. An agent the person is watching always asks.
 */
export type CloudAgentLimits = {
  /** False: an unattended agent may not make, copy or move anything. A size change always needs the person. */
  unattendedSpend: boolean;
  /** New machines (made, copied or moved) unattended agents may start in a UTC day. */
  machinesPerDay: number;
  /** The largest size an unattended agent may pick. */
  maxShape: CloudShapeId;
  /**
   * Older apps' limit on paid extra disk, which ADE Cloud no longer sells.
   * Read and kept as saved so an older app finds it; nothing here shows or uses it.
   */
  extraDiskMonthCents?: number | null;
  /**
   * "May they start a Mac?": with `unattendedSpend` also on, a full-auto chat
   * or an automation run may start a DAEX Cloud Mac with no card, within
   * `machinesPerDay`. Unset or false (every preset): a Mac start always shows
   * the person its "Start the Mac" card. A DAEX MCP app never starts one alone.
   */
  allowMacStart?: boolean;
  /**
   * Saved always-allow rules for starting DAEX Cloud lane computers without
   * asking on a card. Daily count, largest size, credits and plan limits still
   * apply. Granted only by a person's own click on the approval card.
   */
  alwaysAllow?: CloudAgentAlwaysAllowRule[];
  /**
   * Set when ADE couldn't read the account's copy: these are this computer's
   * copy or the default, and may be out of date.
   */
  fallback?: true;
};

export type { CloudAgentAlwaysAllowOs, CloudAgentAlwaysAllowRule, CloudAgentAlwaysAllowScope };

const CLOUD_ALWAYS_ALLOW_SCOPES: ReadonlySet<string> = new Set<CloudAgentAlwaysAllowScope>(["chat", "scout", "project", "all"]);
const CLOUD_ALWAYS_ALLOW_OSES: ReadonlySet<string> = new Set<CloudAgentAlwaysAllowOs>(["linux", "mac", "iphone"]);
const CLOUD_ALWAYS_ALLOW_TARGET_MAX = 200;
const CLOUD_ALWAYS_ALLOW_LABEL_MAX = 120;

/** Canonical id for one always-allow rule. */
export function cloudAlwaysAllowRuleId(rule: Pick<CloudAgentAlwaysAllowRule, "scope" | "os" | "target">): string {
  return rule.target ? `${rule.scope}:${rule.os}:${rule.target}` : `${rule.scope}:${rule.os}`;
}

/** Short display label for a normalized repository origin (`github.com/acme/widgets` → `acme/widgets`). */
export function shortCloudProjectLabel(origin: string | null | undefined): string | null {
  const normalized = normalizeGitRemoteIdentity(origin);
  if (!normalized) return null;
  const parts = normalized.split("/");
  if (parts.length >= 3) return parts.slice(1).join("/");
  return normalized;
}

/** Validates and normalizes one always-allow rule; returns null if malformed. */
export function normalizeCloudAlwaysAllowRule(raw: unknown): CloudAgentAlwaysAllowRule | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const entry = raw as Record<string, unknown>;
  const scope = typeof entry.scope === "string" && CLOUD_ALWAYS_ALLOW_SCOPES.has(entry.scope)
    ? entry.scope as CloudAgentAlwaysAllowScope
    : null;
  const os = typeof entry.os === "string" && CLOUD_ALWAYS_ALLOW_OSES.has(entry.os)
    ? entry.os as CloudAgentAlwaysAllowOs
    : null;
  if (!scope || !os) return null;
  let target: string | null = null;
  if (scope === "all") {
    if (entry.target != null && entry.target !== "") return null;
  } else {
    if (typeof entry.target !== "string") return null;
    const trimmed = entry.target.trim();
    if (!trimmed || trimmed.length > CLOUD_ALWAYS_ALLOW_TARGET_MAX) return null;
    target = scope === "project" ? (normalizeGitRemoteIdentity(trimmed) ?? trimmed.toLowerCase()) : trimmed;
  }
  let label: string | null = null;
  if (entry.label != null) {
    if (typeof entry.label !== "string") return null;
    const trimmed = entry.label.trim().slice(0, CLOUD_ALWAYS_ALLOW_LABEL_MAX);
    label = trimmed || null;
  }
  if (entry.createdAt !== undefined && (typeof entry.createdAt !== "number" || !Number.isFinite(entry.createdAt) || entry.createdAt < 0)) {
    return null;
  }
  const createdAt = typeof entry.createdAt === "number" ? Math.floor(entry.createdAt) : 0;
  return {
    id: cloudAlwaysAllowRuleId({ scope, os, target }),
    scope,
    os,
    target,
    label: scope === "all" ? null : label,
    createdAt,
  };
}

/** Normalizes and deduplicates an always-allow rule list (bounded at `CLOUD_ALWAYS_ALLOW_MAX_RULES`). */
export function normalizeCloudAlwaysAllowRules(raw: unknown): CloudAgentAlwaysAllowRule[] {
  if (!Array.isArray(raw)) return [];
  const byId = new Map<string, CloudAgentAlwaysAllowRule>();
  for (const item of raw) {
    const rule = normalizeCloudAlwaysAllowRule(item);
    if (!rule) continue;
    byId.set(rule.id, rule);
    if (byId.size >= CLOUD_ALWAYS_ALLOW_MAX_RULES) break;
  }
  return Array.from(byId.values());
}

/** Strict parser for writes: returns null when any item is invalid or the list exceeds the cap. */
export function parseCloudAlwaysAllowRulesStrict(raw: unknown): CloudAgentAlwaysAllowRule[] | null {
  if (!Array.isArray(raw) || raw.length > CLOUD_ALWAYS_ALLOW_MAX_RULES) return null;
  const byId = new Map<string, CloudAgentAlwaysAllowRule>();
  for (const item of raw) {
    const rule = normalizeCloudAlwaysAllowRule(item);
    if (!rule) return null;
    byId.set(rule.id, rule);
  }
  return Array.from(byId.values());
}

/** Whether two always-allow lists hold the exact same rules. */
export function cloudAlwaysAllowRulesEqual(
  a: readonly CloudAgentAlwaysAllowRule[] | null | undefined,
  b: readonly CloudAgentAlwaysAllowRule[] | null | undefined,
): boolean {
  const left = normalizeCloudAlwaysAllowRules(a);
  const right = normalizeCloudAlwaysAllowRules(b);
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) {
    const l = left[i]!;
    const r = right[i]!;
    if (l.id !== r.id || l.label !== r.label || l.createdAt !== r.createdAt) return false;
  }
  return true;
}

/**
 * True if `next` grants or widens any always-allow rule compared to `previous`
 * (adds any rule id not already present in `previous`). Removing rules is
 * tightening and returns false.
 */
export function cloudAlwaysAllowIsWidened(
  previous: readonly CloudAgentAlwaysAllowRule[] | null | undefined,
  next: readonly CloudAgentAlwaysAllowRule[] | null | undefined,
): boolean {
  const prevIds = new Set(normalizeCloudAlwaysAllowRules(previous).map((rule) => rule.id));
  for (const rule of normalizeCloudAlwaysAllowRules(next)) {
    if (!prevIds.has(rule.id)) return true;
  }
  return false;
}

/**
 * Finds the most specific saved always-allow rule matching a lane start
 * (`chat`/`scout` -> `project` -> `all`). Only matches rules for the exact
 * requested OS (`linux` or `mac`).
 */
export function findMatchingCloudAlwaysAllow(
  rules: readonly CloudAgentAlwaysAllowRule[] | null | undefined,
  context: {
    os: CloudAgentAlwaysAllowOs;
    callerKind: "chat" | "scout";
    callerId: string | null;
    projectOrigin: string | null;
  },
): CloudAgentAlwaysAllowRule | null {
  const list = normalizeCloudAlwaysAllowRules(rules);
  if (!list.length) return null;
  const normalizedProject = normalizeGitRemoteIdentity(context.projectOrigin);
  let projectMatch: CloudAgentAlwaysAllowRule | null = null;
  let allMatch: CloudAgentAlwaysAllowRule | null = null;
  for (const rule of list) {
    if (rule.os !== context.os) continue;
    if (rule.scope === context.callerKind && context.callerId && rule.target === context.callerId) {
      return rule;
    }
    if (rule.scope === "project" && normalizedProject && rule.target) {
      const ruleRepo = normalizeGitRemoteIdentity(rule.target) ?? rule.target.toLowerCase();
      if (ruleRepo === normalizedProject) projectMatch = rule;
    }
    if (rule.scope === "all") allMatch = rule;
  }
  return projectMatch ?? allMatch;
}

/** Short human-readable title and subtitle for one saved always-allow rule. */
export function describeCloudAlwaysAllowRule(rule: CloudAgentAlwaysAllowRule): {
  title: string;
  subtitle: string;
  osLabel: string;
} {
  const osLabel = rule.os === "mac" ? "Mac lanes" : rule.os === "iphone" ? "Cloud iPhone" : "Linux lanes";
  switch (rule.scope) {
    case "all":
      return {
        title: `All agents in ${BRAND.NAME}`,
        subtitle: "Any chat or scout on any machine",
        osLabel,
      };
    case "project": {
      const repo = rule.label || shortCloudProjectLabel(rule.target) || rule.target || "This project";
      return {
        title: `Any agent in ${repo}`,
        subtitle: "On all machines",
        osLabel,
      };
    }
    case "scout":
      return {
        title: rule.label ? rule.label : "Saved scout",
        subtitle: "Scout on all machines",
        osLabel,
      };
    case "chat":
      return {
        title: rule.label ? rule.label : "Saved chat",
        subtitle: "This chat only",
        osLabel,
      };
  }
}

export type CloudLimitsPreset = "ask" | "balanced" | "hands_off";
export const CLOUD_LIMITS_PRESETS: Readonly<Record<CloudLimitsPreset, CloudAgentLimits>> = {
  ask: { unattendedSpend: false, machinesPerDay: 1, maxShape: "4x8", allowMacStart: false },
  balanced: { unattendedSpend: true, machinesPerDay: 3, maxShape: "4x16", allowMacStart: false },
  hands_off: { unattendedSpend: true, machinesPerDay: 10, maxShape: "4x32", allowMacStart: false },
};
export const CLOUD_DEFAULT_AGENT_LIMITS: CloudAgentLimits = CLOUD_LIMITS_PRESETS.balanced;
export const CLOUD_MACHINES_PER_DAY_CHOICES = [1, 3, 5, 10] as const;
/** The preset these limits match, or null (Custom). */
export function cloudLimitsPresetOf(limits: CloudAgentLimits): CloudLimitsPreset | null {
  for (const [id, preset] of Object.entries(CLOUD_LIMITS_PRESETS) as Array<[CloudLimitsPreset, CloudAgentLimits]>) {
    if (
      preset.unattendedSpend === limits.unattendedSpend
      && preset.machinesPerDay === limits.machinesPerDay
      && preset.maxShape === limits.maxShape
      && (preset.allowMacStart === true) === (limits.allowMacStart === true)
    ) {
      return id;
    }
  }
  return null;
}

/** Bigger sizes later: whether `shape` is within `max`. */
export function cloudShapeWithin(shape: CloudShapeId, max: CloudShapeId): boolean {
  const order = CLOUD_SHAPES.map((entry) => entry.id);
  return order.indexOf(shape) <= order.indexOf(max);
}

export type { CloudAccountState, CloudCatalog, CloudHoursState, CloudPaidPlanId, CloudPlanChangeTiming, CloudPlanFacts, CloudPlanId };
export type { CloudPlanCleanup, CloudPlanCleanupComputer, CloudPlanCleanupDone, CloudPlanCleanupPick, CloudTimedWakesCancelled };
export type { CloudDiskUsage, CloudDiskUsageItem, CloudDiskUsageKind, CloudDiskUsageReport, CloudIdleCleanupEntry, CloudIgnoredFiles, CloudLaneWork };
/** A lane computer's live status (its status menu) and its brain's work report. */
export type { CloudComputerActivityReport, CloudComputerStatus };

/**
 * What opening checkout did: a browser page opened, or the plan changed
 * without one. A downgrade made with a pick carries `freeing`, the computers
 * ADE frees now; one made without a pick over the cheaper plan's limits
 * carries `cleanup`, what goes over (show its `sentence`).
 */
export type CloudOpenCheckoutResult = { opened: boolean; change?: CloudPlanChangeTiming; cleanup?: CloudPlanCleanup; freeing?: string[] };

/** The server's sentence for what needs credits at 0. The server enforces it; these two only stop a request that can't work. */
export const CLOUD_OUT_OF_HOURS_MESSAGE = `You're out of ${BRAND.CLOUD_NAME} credits for this period.`;

export const CLOUD_HOURS_UNKNOWN_MESSAGE =
  `${BRAND.NAME} couldn't read your ${BRAND.CLOUD_NAME} credits, so it didn't start or change a computer. Try again in a minute.`;

export function cloudOutOfHours(account: Pick<CloudAccountState, "hours"> | null | undefined): boolean {
  return account?.hours.state === "zero";
}

/*
 * Referrals, earned hours and the free plan per computer. A server from
 * before them leaves these out; each reader answers what that server meant.
 */

const finite = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) ? value : 0);

/** Earned hours (used after the plan's hours, before extra hours; they never expire). Zeros from an older server. */
export function cloudEarnedHoursOf(account: Pick<CloudAccountState, "earnedHours"> | null | undefined): CloudEarnedHours {
  const earned = account?.earnedHours;
  return { leftMilli: finite(earned?.leftMilli), usedThisPeriodMilli: finite(earned?.usedThisPeriodMilli), grantedMilli: finite(earned?.grantedMilli) };
}

/**
 * The hours work can still use now: the plan's own left plus earned ones
 * (used after the plan's). The one rule the header ring, the dashboard's
 * forecast, the sizes and the composer read.
 */
export function cloudHoursLeftMilli(account: Pick<CloudAccountState, "hours" | "earnedHours">): number {
  return account.hours.leftMilli + Math.max(0, cloudEarnedHoursOf(account).leftMilli);
}

/** The name DAEX shows for a computer it made with no lane name (`cloudMachineCreator`). */
export const CLOUD_MACHINE_DEFAULT_NAME = `${BRAND.CLOUD_NAME} computer`;

/**
 * True for the name DAEX gives a computer with no lane name, under either
 * product name (computers made before the rename keep "ADE Cloud computer").
 */
export function isCloudMachineDefaultName(name: string | null | undefined): boolean {
  const trimmed = name?.trim();
  return !!trimmed && displayLegacyDefaultName(trimmed) === CLOUD_MACHINE_DEFAULT_NAME;
}

/** At this share of one computer's disk, ADE warns and offers "Free up space". */
export const CLOUD_DISK_WARN_SHARE = 0.8;

/** Percent of a limit used, 0 to 100; 0 for no limit. */
export function percentOf(used: number, limit: number): number {
  if (!(limit > 0)) return 0;
  return Math.max(0, Math.min(100, (used / limit) * 100));
}

/** "3.4 GB", "820 MB". */
export function formatCloudGb(gb: number): string {
  if (gb > 0 && gb < 1) return `${Math.max(1, Math.round(gb * 1000))} MB`;
  return `${gb >= 100 ? Math.round(gb) : Math.round(gb * 10) / 10} GB`;
}

/** Whether the account gets the free plan's hours. An older server gives every account the free plan: `unclaimed`. */
export function cloudFreePlanOf(account: Pick<CloudAccountState, "freePlan"> | null | undefined): CloudFreePlan {
  const state = account?.freePlan?.state;
  const github = cloudFreePlanGithubOf(account?.freePlan?.github);
  if (state !== "claimed" && state !== "refused" && state !== "unclaimed") return { state: "unclaimed", sentence: null, github };
  const sentence = account?.freePlan?.sentence;
  return { state, sentence: typeof sentence === "string" && sentence ? sentence : null, github };
}

const FREE_GITHUB_STATES = new Set<string>(["ok", "no_github", "too_new", "used", "checking"]);

/** The free plan's GitHub rules from any answer; an older server (or an unknown state) reads as `ok`. */
export function cloudFreePlanGithubOf(value: unknown): CloudFreePlanGithub {
  const raw = value && typeof value === "object" ? value as Record<string, unknown> : null;
  const state = typeof raw?.state === "string" && FREE_GITHUB_STATES.has(raw.state) ? raw.state as CloudFreePlanGithubState : "ok";
  if (state === "ok") return { state, oldEnoughAt: null, canUnlockWithCard: false, githubLogin: null, sentence: null };
  return {
    state,
    oldEnoughAt: typeof raw?.oldEnoughAt === "number" && Number.isFinite(raw.oldEnoughAt) ? raw.oldEnoughAt : null,
    canUnlockWithCard: raw?.canUnlockWithCard === true,
    githubLogin: typeof raw?.githubLogin === "string" && raw.githubLogin ? raw.githubLogin : null,
    sentence: typeof raw?.sentence === "string" && raw.sentence ? raw.sentence : null,
  };
}

/** The account's referral summary, or null when the server sent none (an older server, or it couldn't build one). */
export function cloudReferralOf(account: Pick<CloudAccountState, "referral"> | null | undefined): CloudReferralSummary | null {
  return readCloudReferralSummary(account?.referral);
}

/** A referral summary from any answer (`/cloud/referrals`, the account, a redeem), or null when it isn't one. */
export function readCloudReferralSummary(value: unknown): CloudReferralSummary | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  if (typeof raw.code !== "string" || !raw.code || typeof raw.link !== "string") return null;
  const referredState = raw.referredState === "pending" || raw.referredState === "rewarded" || raw.referredState === "refused" ? raw.referredState : null;
  return {
    code: raw.code,
    link: raw.link,
    friendsJoined: finite(raw.friendsJoined),
    rewardsPaid: finite(raw.rewardsPaid),
    rewardsLeft: finite(raw.rewardsLeft),
    rewardLimit: finite(raw.rewardLimit),
    rewardMilli: finite(raw.rewardMilli),
    hoursEarnedMilli: finite(raw.hoursEarnedMilli),
    canEnterCode: raw.canEnterCode === true,
    enterCodeUntil: typeof raw.enterCodeUntil === "number" ? raw.enterCodeUntil : null,
    hasReferrer: raw.hasReferrer === true,
    referredState,
  };
}

/** The server's reason for refusing an invite, or null when it isn't one it gives. */
export function readCloudInviteRefusalReason(value: unknown): CloudInviteRefusalReason | null {
  return (CLOUD_INVITE_REFUSAL_REASONS as readonly unknown[]).includes(value) ? value as CloudInviteRefusalReason : null;
}

/** What a cheaper plan would free (the checkout's warning), or null when the answer isn't one. */
export function readCloudPlanCleanup(value: unknown): CloudPlanCleanup | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  if (typeof raw.sentence !== "string") return null;
  if (raw.planId !== "free" && !isPaidPlanId(raw.planId)) return null;
  const text = (entry: unknown): string | null => (typeof entry === "string" && entry ? entry : null);
  const computersOf = (list: unknown): CloudPlanCleanupComputer[] => (Array.isArray(list)
    ? list.flatMap((entry): CloudPlanCleanupComputer[] => {
      if (!entry || typeof entry !== "object") return [];
      const computer = entry as Record<string, unknown>;
      if (typeof computer.instanceId !== "string" || !computer.instanceId) return [];
      return [{
        instanceId: computer.instanceId,
        name: text(computer.name),
        laneName: text(computer.laneName),
        branch: text(computer.branch),
        diskGb: finite(computer.diskGb),
        ...(typeof computer.createdAt === "number" && Number.isFinite(computer.createdAt) ? { createdAt: computer.createdAt } : {}),
      }];
    })
    : []);
  const freeing = raw.freeing && typeof raw.freeing === "object" ? raw.freeing as Record<string, unknown> : null;
  return {
    planId: raw.planId,
    computers: computersOf(raw.computers),
    ...(Array.isArray(raw.choices) ? { choices: computersOf(raw.choices) } : {}),
    usedGb: finite(raw.usedGb),
    limitGb: finite(raw.limitGb),
    ...(typeof raw.computerCount === "number" && Number.isFinite(raw.computerCount) ? { computerCount: raw.computerCount } : {}),
    ...(typeof raw.computerLimit === "number" && Number.isFinite(raw.computerLimit) ? { computerLimit: raw.computerLimit } : {}),
    startsAt: typeof raw.startsAt === "number" && Number.isFinite(raw.startsAt) ? raw.startsAt : null,
    freeing: freeing && typeof freeing.push === "boolean" && Array.isArray(freeing.instanceIds) && typeof freeing.at === "number"
      ? { push: freeing.push, at: freeing.at, instanceIds: freeing.instanceIds.filter((id): id is string => typeof id === "string") }
      : null,
    sentence: raw.sentence,
  };
}

/** What entering an invite code did: taken (and whether it paid at once), or the server's one sentence and reason. */
export type CloudInviteRedeemOutcome =
  | { ok: true; rewarded: boolean; referral: CloudReferralSummary | null }
  | { ok: false; reason: CloudInviteRefusalReason | "unavailable"; message: string };

/**
 * Why work that nobody approves (a full-auto chat, an automation, the
 * ready-machine keeper, a sign-in the brain approves itself) may not go ahead:
 * the account is out of hours, or ADE could not read it. Unknown counts as out.
 * Null when it may go ahead.
 */
export function cloudUnattendedHoursBlock(
  account: Pick<CloudAccountState, "hours"> | null | undefined,
): "hours_unknown" | "out_of_hours" | null {
  if (!account) return "hours_unknown";
  return cloudOutOfHours(account) ? "out_of_hours" : null;
}

/** Whether a `cloud` action domain says this account has ADE Cloud; false when it can't say. */
export async function cloudDomainEnabled(
  domain: Record<string, unknown> | null | undefined,
  onError?: (error: unknown) => void,
): Promise<boolean> {
  const access = domain?.access;
  if (typeof access !== "function") return false;
  try {
    return ((await access.call(domain)) as { enabled?: unknown } | null)?.enabled === true;
  } catch (error) {
    onError?.(error);
    return false;
  }
}

/** "1,600", "299.8" or "49.5" from thousandths (credits): lives with the unit's words. */
export { formatCloudHours } from "./cloudUnitWords";

/** The banner for an account, or null when there is nothing to warn about. */
export type CloudAccountBanner = {
  id: string;
  tone: "info" | "warning";
  title: string;
  detail: string;
};

export function formatCloudDate(ms: number): string {
  return new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" });
}

/** The account banner while the free plan's GitHub rules hold its hours (the dashboard's plan card says it there). */
export const CLOUD_FREE_GITHUB_BANNER_ID = "cloud-free-github";
export const CLOUD_FREE_REFUSED_BANNER_ID = "cloud-free-refused";

/** Where a sentence shows: the desktop app (or the CLI), or the hosted web client in a browser. */
export type CloudSentencePlace = "app" | "browser";

/**
 * Why a refused free plan has no free credits, or null when it isn't refused.
 * The server's sentence says "This computer", which is right in the desktop
 * app: the rule counts the computer the desktop app runs on. A browser is
 * never that computer, so the web says which computer it means, with Plus's
 * credits from the catalog at the account's scale.
 */
export function cloudFreePlanRefusedText(
  account: Pick<CloudAccountState, "freePlan" | "catalog" | "credits"> & { pricing?: CloudAccountState["pricing"] },
  place: CloudSentencePlace = "app",
): string | null {
  const freePlan = cloudFreePlanOf(account);
  if (freePlan.state !== "refused" || !freePlan.sentence) return null;
  if (place === "app") return freePlan.sentence;
  const plus = cloudCatalogOf(account).plans.plus?.includedMilli;
  const words = cloudUnitWords(account);
  const plusLine = plus != null && plus > 0 ? ` Plus gives you ${words.num(plus)} ${words.noun} a month.` : "";
  return `Another account already used the free credits on a computer where you use the ${BRAND.NAME} app.${plusLine}`;
}

/** "You're out of hours", "You've used 95%", a failed payment: one banner, the most urgent. */
export function cloudAccountBanner(account: CloudAccountState, place: CloudSentencePlace = "app"): CloudAccountBanner | null {
  const resetDate = formatCloudDate(account.billing.periodEnd);
  const words = cloudUnitWords(account);
  const { noun } = words;
  const catalog = cloudCatalogOf(account);
  if (account.billing.notice === "past_due") {
    return {
      id: "cloud-hours-past-due",
      tone: "warning",
      title: `Your last ${BRAND.CLOUD_NAME} payment failed`,
      detail: "Your account follows the free plan until it's paid. Update your card to bring your plan back.",
    };
  }
  // The free plan's GitHub rules hold its hours: they don't come back at the reset, so say why instead.
  const github = account.rules === "free" ? cloudFreePlanOf(account).github : undefined;
  if (account.hours.state === "zero" && github && github.state !== "ok" && github.sentence) {
    return { id: CLOUD_FREE_GITHUB_BANNER_ID, tone: "warning", title: `Free ${noun} wait on GitHub`, detail: github.sentence };
  }
  // Another account already used this computer's free plan: those hours never come back at the reset, so never say "until Dec 1".
  const refused = account.rules === "free" ? cloudFreePlanRefusedText(account, place) : null;
  if (account.hours.state === "zero" && refused) {
    return { id: CLOUD_FREE_REFUSED_BANNER_ID, tone: "warning", title: `No free ${noun} on this account`, detail: refused };
  }
  if (account.hours.state === "zero") {
    // Small computers usually never use hours, so they keep working: only the bigger sizes stop.
    // A Free account whose Small uses hours (sponsored cards off) stops every size.
    const bigger = cloudSmallUsesHours(catalog)
      ? account.pricing
        ? `Your cloud computers are stopped until ${resetDate}. Small computers are free while a chat with ads is in use.`
        : `Your cloud computers are stopped until ${resetDate}. Turn on sponsored cards in Settings › ${BRAND.CLOUD_NAME} to keep Small computers unlimited.`
      : `Medium, Large and X-Large computers${account.phone?.access === "on" ? ` and the ${BRAND.CLOUD_NAME} iPhone` : ""} are stopped until ${resetDate}. Small computers keep working.`;
    const plans = cloudCatalogHasMax(catalog)
      ? ` Plus has ${words.num(catalog.plans.plus.includedMilli)} ${noun} a month, Pro ${words.num(catalog.plans.pro.includedMilli)} and Max ${words.num(catalog.plans.max.includedMilli)}.`
      : cloudCatalogHasPro(catalog)
        ? ` Plus has ${words.num(catalog.plans.plus.includedMilli)} ${noun} a month, and Pro ${words.num(catalog.plans.pro.includedMilli)}.`
        : ` The paid plan has ${words.num(catalog.plans.paid.includedMilli)} ${noun} a month.`;
    return {
      id: "cloud-hours-zero",
      tone: "warning",
      title: "You're out of credits",
      detail: account.extraHours.available ? `${bigger} Turn on ${words.extra.toLowerCase()} to keep going sooner.` : `${bigger}${plans}`,
    };
  }
  if (account.hours.state === "warn95" || account.hours.state === "warn80") {
    const percent = account.hours.state === "warn95" ? 95 : 80;
    return {
      id: `cloud-hours-${percent}`,
      tone: percent === 95 ? "warning" : "info",
      title: `You've used ${percent}% of your ${BRAND.CLOUD_NAME} ${noun}`,
      detail: `${words.milli(account.hours.leftMilli)} left until ${resetDate}.`,
    };
  }
  if (account.billing.notice === "restored") {
    return { id: "cloud-hours-restored", tone: "info", title: `Your ${BRAND.CLOUD_NAME} plan is back`, detail: "Your payment went through. Thanks." };
  }
  return null;
}

export type CloudMachinesResult = {
  /**
   * `ok`: read. `not_connected`: no ADE Cloud from here (no access, signed out, or the vault couldn't be read), with `message` saying which. `access_refused`: the
   * provider refused this account. `unreachable`: the provider did not answer.
   */
  state: "ok" | "not_connected" | "access_refused" | "unreachable";
  machines: CloudMachine[];
  instanceCount: number | null;
  runningCount: number | null;
  /** Plan and hours, or null when they couldn't be read; the computers still show. */
  account: CloudAccountState | null;
  /**
   * Instances with use in the last 90 days that are gone from the account,
   * whose ADE rows stay on the account until someone removes them.
   */
  deletedInstanceIds?: string[];
  /** A plain sentence for `access_refused` and `unreachable`. */
  message: string | null;
  /**
   * The web app with none of the account's computers online read the plan
   * and hours from the account server, but its list of computers
   * (`GET /cloud/instances`) failed: `machines` is empty because the list
   * wasn't read, not because there are none.
   */
  computersUnread?: boolean;
};

export type CloudMachineActionKind = "sleep" | "wake" | "resize" | "backup" | "delete" | "update";

export type CloudMachineActionArgs = {
  instanceId: string;
  action: CloudMachineActionKind;
  /** The new size, for `resize`. */
  shape?: CloudShapeId;
  /** For `resize`: the new disk in GB (a multiple of the catalog's step, never smaller). Keeps the size when `shape` is unset. */
  disk?: number;
  /** For `wake` and `resize`: `mcp` when an outside agent (ADE MCP) asked; the server refuses it on the free plan (`outside_agent_free_plan`). */
  origin?: "mcp";
  /**
   * For a `resize` that grows the disk: the person confirmed the restart it
   * takes. The server refuses a grow on a running computer without it.
   */
  computerIdle?: boolean;
  /** For `delete`: the box's ADE machine, removed from the account once the box is gone. */
  machineKey?: string | null;
  /** For `delete`: who asked, for the server's delete log (an agent's chat; a person's desktop leaves it unset). */
  who?: string | null;
  /**
   * For `delete`: keep the lane the computer was made for, as a lane without
   * a computer on `branchRef` ("Keep the lane on a fresh computer"). The
   * caller pushed its work first.
   */
  keepLane?: { branchRef: string | null } | null;
  /** For `delete`: keep this computer's saved chats on DAEX Cloud instead of deleting them with the computer. */
  keepChats?: boolean;
  /** For `delete`: go only while the computer still rests from this rest (`CloudLaneDeleteOptions.onlyIfRestedAt`). */
  onlyIfRestedAt?: number;
};

export type CloudMachineActionResult = {
  ok: boolean;
  /** One plain line: what happened, or why it didn't. */
  message: string;
  /**
   * What stops the action, so the card can offer the way out:
   * plans and hours (0 hours, all the plan's computers in use, or more
   * computers than the plan in force allows), or wait for a backup window.
   */
  blocker: "rate_limited" | "out_of_hours" | "computer_limit" | "over_plan_limits" | null;
  /** With `computer_limit`: what the limit card shows (the server's `CloudComputerLimitDetail`). */
  computerLimit?: CloudComputerLimitDetail | null;
  /** For `delete`: the box is gone but its account row could not be removed. */
  accountRowLeft?: boolean;
  /**
   * For a refused disk grow or resize: the server's reason
   * (`CloudDiskRefusalReason`, or another string from a newer server).
   * `message` always says it plainly.
   */
  diskRefusal?: { reason: string };
  /**
   * A refusal that passes on its own (the server's `try_again`: a Mac still
   * saving its drive): a notice to wait, not a failure to report.
   */
  retryLater?: boolean;
};

/**
 * "Full computer · Large · 4 CPU · 8 GB · 4 GB disk". A lane size's name is
 * the catalog's for that kind and shape, the same name the size list and the
 * pickers use (a full 4 CPU / 8 GB computer is Large, not Medium), never the
 * bare shape's. A catalog size with no lane size has no name of its own (its
 * label only repeats the CPU and memory), so the line names none. Pass the
 * account's catalog (`cloudCatalogOf`); the fallback is for no account yet.
 */
export function describeCloudMachineSize(
  machine: Pick<CloudMachine, "type" | "resources" | "shapeId">,
  catalog: Pick<CloudCatalog, "sizes"> = CLOUD_CATALOG_FALLBACK,
): string {
  const resources = machine.resources;
  const shape = resources ?? (machine.shapeId ? cloudShapeById(machine.shapeId) : null);
  const name = shape ? cloudSizeName(cloudMachineKindOf(machine.type), shape, catalog) : null;
  const size = resources ? `${resources.cpu} CPU · ${resources.memoryGb} GB` : null;
  // Only when the provider says it: a grown disk is the one size a resize can't undo.
  const diskGb = resources?.diskGb;
  const disk = typeof diskGb === "number" && Number.isFinite(diskGb) && diskGb > 0 ? `${diskGb} GB disk` : null;
  return [machine.type === "vm" ? "Full computer" : null, name, size, disk].filter(Boolean).join(" · ");
}

/**
 * A size's name for this kind of computer: the catalog's lane size of that
 * kind and shape, the name the size list and the pickers use (a full
 * 4 CPU / 8 GB computer is Large, a standard one Medium). Null for a size
 * with no lane size of its own: its catalog label only repeats the CPU and
 * memory. A shape the catalog doesn't list keeps its own name on a standard
 * computer, and the full computer's name (`cloudFullComputerSizeLabel`).
 */
export function cloudSizeName(
  kind: CloudMachineKind,
  shape: Pick<CloudShape, "cpu" | "memoryGb">,
  catalog: Pick<CloudCatalog, "sizes"> = CLOUD_CATALOG_FALLBACK,
): string | null {
  const type = cloudInstanceType(kind);
  const sized = catalog.sizes.find((entry) => entry.type === type && entry.cpu === shape.cpu && entry.memoryGb === shape.memoryGb);
  if (sized) return sized.tier ? sized.label ?? null : null;
  const known = cloudShapeFor(shape);
  if (!known) return null;
  return kind === "vm" ? cloudFullComputerSizeLabel(known) : known.label;
}

/** The kind of machine this instance type is. */
export function cloudMachineKindOf(type: CloudMachineType): CloudMachineKind {
  return type === "vm" ? "vm" : "box";
}

/** The shape ADE offers for these resources (cpu and memory decide it), or null. */
export function cloudShapeFor(resources: Pick<CloudResources, "cpu" | "memoryGb"> | null): CloudShape | null {
  if (!resources) return null;
  return CLOUD_SHAPES.find((shape) => shape.cpu === resources.cpu && shape.memoryGb === resources.memoryGb) ?? null;
}

/** a provider instance id, as ADE accepts one from a caller. */
export function isCloudInstanceId(value: unknown): value is string {
  return typeof value === "string" && /^[a-z0-9]{4,40}$/.test(value);
}
