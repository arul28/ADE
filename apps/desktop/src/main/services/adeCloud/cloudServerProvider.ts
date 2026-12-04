/**
 * ADE Cloud as a `CloudProvider`, through ADE's own server (the account
 * directory's `/cloud/*` routes, `apps/account-directory/src/cloud/contract.ts`).
 * The signed-in account token is the only credential: the provider's key lives
 * on the server and nothing on this computer ever sees it.
 *
 * The server answers errors as `{ error: { code, message } }` with `message`
 * already one plain sentence; that sentence is the error the person sees.
 */

import { cloudClientHeaders } from "../../../shared/cloudClientHeaders";
import { CLOUD_COMPUTER_LIMIT_CODE, readCloudComputerLimitDetail, readCloudPlanCleanup, readCloudReferralSummary, type CloudAccountState, type CloudComputerLimitDetail, type CloudComputerStatus, type CloudFreeUnlockResult } from "../../../shared/adeCloud";
import {
  CLOUD_COMPUTER_FEATURES,
  CLOUD_COMPUTER_HEADER,
  CLOUD_COMPUTER_PLATFORM_HEADER,
  CLOUD_PATHS,
  CLOUD_PHONE_PROVIDERS,
  cloudInstanceMacViewPath,
  type CloudCheckoutResult,
  type CloudInviteRedeemResult,
  type CloudLaneWithoutComputer,
  type CloudMacViewLink,
  type CloudCopyRecord,
  type CloudFreeRecord,
  type CloudMoveRecord,
  type CloudPhoneCallRequest,
  type CloudPhoneProviderChoice,
  type CloudPhoneStart,
  type CloudPhoneState,
  type CloudPhoneView,
  type CloudReferralSummary,
  readCloudSponsoredPick,
  isCloudRefusalCode,
  type CloudSponsoredIndexAnswer,
  type CloudSponsoredIndexRequest,
} from "../../../../../account-directory/src/cloud/contract";
import {
  CLOUD_ACCESS_REFUSED,
  CloudProviderError,
  type CloudCreateInstanceInput,
  type CloudExecResult,
  type CloudInstance,
  type CloudAccessAnswer,
  type CloudProvider,
  type CloudUpdateChannel,
  type CloudUpdateCheck,
  type CloudStartOptions,
} from "./cloudProvider";
import { cloudSavedChatLaneUrl, cloudSavedChatUrl, cloudSavedChatsUrl, type CloudSavedChatList, type CloudSavedChatPage } from "../../../shared/cloudSavedChats";
import { markExpected } from "../../../shared/expectedError";
import { BRAND } from "../../../shared/brand";
import { cloudMacViewLinkOf } from "../../../shared/cloudMac";
import { CLOUD_LIFECYCLE_REQUEST_MS } from "../../../shared/wokenMachine";

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

/** Under the 30 s an IPC call may wait, so a slow answer reads as ADE Cloud's, not the app's. */
const REQUEST_TIMEOUT_MS = 20_000;
/** A create returns once the computer is running, which takes tens of seconds. */
const CREATE_TIMEOUT_MS = 5 * 60_000;
/** Lifecycle calls answer once the computer reached its new state. */
const LIFECYCLE_TIMEOUT_MS = CLOUD_LIFECYCLE_REQUEST_MS;
const BACKUP_TIMEOUT_MS = 15 * 60_000;
/** The server applies an exec's own timeout; this leaves room for its answer. */
const EXEC_RESPONSE_GRACE_MS = 10_000;

const INSTANCES = "/cloud/instances";

/** This computer's free-plan id (`CLOUD_COMPUTER_HEADER`) and its OS (`CLOUD_COMPUTER_PLATFORM_HEADER`). */
export type CloudComputerSignal = { id: string; platform: NodeJS.Platform };

export type CloudServerProviderDeps = {
  /** The signed-in account's token, or null when there is none now. */
  accessToken: () => Promise<string | null>;
  /** The account directory (`ADE_ACCOUNT_DIRECTORY_URL` points it at a local server in development). */
  baseUrl: () => string | null;
  /** Names this computer in the server's delete log. */
  deviceName?: () => string | null;
  /** The update track of the app that makes a computer (`stable` or `beta`), sent with each create. */
  updateChannel?: () => CloudUpdateChannel | null;
  /**
   * This computer's id for the free plan (one per physical computer), sent
   * with every call but the access check as `x-ade-computer`; `unreadable`
   * when the OS has none. Left out on an ADE Cloud computer, which never
   * claims a free plan.
   */
  computer?: () => Promise<CloudComputerSignal | null>;
  fetch?: FetchLike;
  logger?: { warn(event: string, meta?: Record<string, unknown>): void };
  /** The account this client is made for (`CloudProvider.account`, `cloudAccessKey`). */
  account: string;
  /** The account signed in now (`cloudAccessKey`): every call checks its token is still `account`'s. */
  signedInAccount?: () => string;
};

export type CloudDeleteContext = {
  who?: string | null;
  reason?: string;
  /** The lane the computer was made for stays, as a lane without a computer (`CloudLaneWithoutComputer`). */
  keepLane?: { branchRef: string | null } | null;
  /** Keep this computer's saved chats on DAEX Cloud instead of deleting them with the computer. */
  keepChats?: boolean;
  /** Delete only while the computer still rests from this rest (`backups.restedAt`); else 409 and nothing goes. */
  onlyIfRestedAt?: number;
};

const BAD_RESPONSE = `${BRAND.CLOUD_NAME} answered with something ${BRAND.NAME} could not read.`;

function instancePath(id: string, action?: string): string {
  const base = `${INSTANCES}/${encodeURIComponent(id)}`;
  return action ? `${base}/${action}` : base;
}

/** A move's record, checked enough that a follower never reads a wrong shape as progress. */
function readMoveRecord(value: unknown): CloudMoveRecord {
  const body = record(value);
  if (typeof body?.moveId !== "string" || typeof body.state !== "string" || typeof body.sourceInstanceId !== "string") {
    throw new CloudProviderError(BAD_RESPONSE, "bad_response", 200);
  }
  return body as unknown as CloudMoveRecord;
}

/** A copy's record, checked the same way. */
function readCopyRecord(value: unknown): CloudCopyRecord {
  const body = record(value);
  if (typeof body?.copyId !== "string" || typeof body.state !== "string" || typeof body.sourceInstanceId !== "string") {
    throw new CloudProviderError(BAD_RESPONSE, "bad_response", 200);
  }
  return body as unknown as CloudCopyRecord;
}

function readFreeRecord(value: unknown): CloudFreeRecord {
  const body = record(value);
  if (typeof body?.freeId !== "string" || typeof body.state !== "string" || typeof body.instanceId !== "string") {
    throw new CloudProviderError(BAD_RESPONSE, "bad_response", 200);
  }
  return body as unknown as CloudFreeRecord;
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function readError(body: unknown): { code: string | null; message: string | null; reason: string | null; computerLimit?: CloudComputerLimitDetail } {
  const error = record(record(body)?.error);
  // All the plan's computers in use: the limit card's facts sit flat on `error` (`CloudComputerLimitDetail`).
  const computerLimit = error?.code === CLOUD_COMPUTER_LIMIT_CODE ? readCloudComputerLimitDetail(error) : null;
  return {
    code: typeof error?.code === "string" ? error.code : null,
    message: typeof error?.message === "string" ? error.message : null,
    // A disk refusal's reason; a reason this build doesn't know still comes with `message`.
    reason: typeof error?.reason === "string" ? error.reason : null,
    ...(computerLimit ? { computerLimit } : {}),
  };
}

function readInstance(body: unknown): CloudInstance {
  const instance = record(body);
  if (typeof instance?.id !== "string" || !instance.id) throw new CloudProviderError(BAD_RESPONSE, "bad_response", 200);
  return {
    ...instance,
    metadata: record(instance.metadata) as Record<string, string> ?? {},
    publicPorts: Array.isArray(instance.publicPorts) ? instance.publicPorts : [],
  } as CloudInstance;
}

function statusOf(body: unknown, fallback: string): string {
  const status = record(body)?.status;
  return typeof status === "string" ? status : fallback;
}

export function createCloudServerProvider(deps: CloudServerProviderDeps): CloudProvider {
  const fetcher: FetchLike = deps.fetch ?? ((input, init) => fetch(input, init));

  /**
   * The signed-in token, only while it is still this client's account: after a switch (even one while the
   * token was read) a call never goes out with another account's token, so it can't start, spend or drive there.
   */
  async function accountToken(): Promise<string> {
    const token = await deps.accessToken();
    // Signed out is a state the person fixes, not a defect.
    if (!token) throw markExpected(new CloudProviderError(`Sign in to ${BRAND.NAME} to use ${BRAND.CLOUD_NAME}.`, CLOUD_ACCESS_REFUSED, 401), "user");
    if (deps.signedInAccount && deps.signedInAccount() !== deps.account) {
      throw markExpected(new CloudProviderError(`The ${BRAND.NAME} account changed. Try again.`, "no_account", 409), "user");
    }
    return token;
  }

  async function request(
    method: string,
    path: string,
    init: { body?: unknown; timeoutMs?: number; signal?: AbortSignal } = {},
  ): Promise<unknown> {
    const base = deps.baseUrl()?.replace(/\/+$/, "");
    if (!base) throw new CloudProviderError(`${BRAND.NAME}'s account service isn't set up on this computer.`, "network", 0);
    const token = await accountToken();
    // Cached after the first read: one OS probe per process. Not on the access
    // check, which every signed-in account polls: the id goes only to an
    // account ADE Cloud lets in.
    const computer = path === CLOUD_PATHS.access ? null : await deps.computer?.().catch(() => null) ?? null;
    const controller = new AbortController();
    const timedOut = () => init.signal?.aborted
      ? new CloudProviderError("Cancelled.", "cancelled", 0)
      : markExpected(new CloudProviderError(`${BRAND.CLOUD_NAME} did not answer in time. Try again.`, "timeout", 0), "network");
    // The caller's signal (a cancelled create) stops the request too.
    const onCallerAbort = () => controller.abort();
    if (init.signal?.aborted) controller.abort();
    else init.signal?.addEventListener("abort", onCallerAbort, { once: true });
    // The timer covers the body too: a server that sends headers and then
    // stalls would otherwise hang the read with no timeout at all.
    const timer = setTimeout(() => controller.abort(), init.timeoutMs ?? REQUEST_TIMEOUT_MS);
    let response: Response;
    let body: unknown;
    try {
      try {
        response = await fetcher(`${base}${path}`, {
          method,
          headers: {
            accept: "application/json",
            authorization: `Bearer ${token}`,
            // This build knows Pricing v3: without it the server answers as to an older build.
            ...cloudClientHeaders(),
            ...(computer ? { [CLOUD_COMPUTER_HEADER]: computer.id, [CLOUD_COMPUTER_PLATFORM_HEADER]: computer.platform } : {}),
            ...(init.body !== undefined ? { "content-type": "application/json" } : {}),
          },
          ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
          signal: controller.signal,
          redirect: "error",
        });
      } catch (error) {
        if (controller.signal.aborted) throw timedOut();
        // Offline, DNS, a dropped connection: the person's network, not a defect.
        throw markExpected(
          new CloudProviderError(`Could not reach ${BRAND.CLOUD_NAME}: ${error instanceof Error ? error.message : String(error)}`, "network", 0),
          "network",
        );
      }
      body = response.status === 204
        ? null
        : await response.json().catch(() => {
          if (controller.signal.aborted) throw timedOut();
          return null;
        });
    } finally {
      clearTimeout(timer);
      init.signal?.removeEventListener("abort", onCallerAbort);
    }
    if (!response.ok) {
      const { code, message, reason, computerLimit } = readError(body);
      // Off the access list, the server answers every route 404. On the list route
      // that means this account, not one computer.
      const refused = response.status === 401 || code === "unauthorized"
        || (response.status === 404 && method === "GET" && path === INSTANCES);
      const failure = new CloudProviderError(
        message ?? (response.status >= 500 ? `${BRAND.CLOUD_NAME} is having trouble right now. Try again in a moment.` : `${BRAND.CLOUD_NAME} answered with an error (${response.status}).`),
        refused ? CLOUD_ACCESS_REFUSED : code ?? `http_${response.status}`,
        response.status,
        { reason, ...(computerLimit ? { computerLimit } : {}) },
      );
      // A gateway or an unavailable server (502/503/504, ADE-BRAIN-97) is the
      // server's failure: the account server reports its own, and every
      // client that met it would report it again. A 500 stays reported.
      if (response.status === 502 || response.status === 503 || response.status === 504) throw markExpected(failure, "network");
      // A refusal the server words for the person ("Update ADE to use your ADE
      // Cloud iPhone.", out of hours, a plan limit), shown as is: an answer,
      // not a defect (ADE-DESKTOP-EF, ADE-BRAIN-9B). A 500 stays reported
      // whatever code it carries.
      if (response.status < 500 && isCloudRefusalCode(code)) throw markExpected(failure, "user");
      throw failure;
    }
    return body;
  }

  return {
    account: deps.account,

    async accessEnabled(): Promise<boolean> {
      return record(await request("GET", "/cloud/access"))?.enabled === true;
    },

    async accessAnswer(): Promise<CloudAccessAnswer> {
      const body = record(await request("GET", "/cloud/access"));
      const enabled = body?.enabled === true;
      const reason = typeof body?.reason === "string" && body.reason.trim() ? body.reason.trim().slice(0, 500) : null;
      // An old server sends only `enabled`: no is read-only (blocked).
      return { enabled, readOnly: enabled ? body?.readOnly === true : true, reason };
    },

    async getAccount(): Promise<CloudAccountState> {
      const account = await request("GET", "/cloud/account");
      // Every surface reads the plan's period; an answer without it is a failed read, not a crash.
      if (!record(record(account)?.billing)) throw new Error(`${BRAND.CLOUD_NAME} sent account details without billing.`);
      return account as CloudAccountState;
    },

    async listInstances(): Promise<CloudInstance[]> {
      const data = record(await request("GET", INSTANCES))?.data;
      // An unreadable reply is a failed read, never "no computers": a caller
      // that reads absence as deleted (a launch's gone-computer check) must not.
      if (!Array.isArray(data)) throw new Error(`${BRAND.CLOUD_NAME} sent a list of computers ${BRAND.NAME} couldn't read.`);
      return data.map(readInstance);
    },

    async getInstance(id: string): Promise<CloudInstance> {
      return readInstance(await request("GET", instancePath(id)));
    },

    async createInstance(input: CloudCreateInstanceInput, signal?: AbortSignal): Promise<CloudInstance> {
      // Every create names a channel, so a Beta app never makes a Stable computer by leaving it out.
      const channel = input.channel ?? deps.updateChannel?.() ?? null;
      const body = channel ? { ...input, channel } : input;
      return readInstance(await request("POST", INSTANCES, { body, timeoutMs: CREATE_TIMEOUT_MS, signal }));
    },

    async deleteInstance(id: string, context?: CloudDeleteContext): Promise<void> {
      await request("DELETE", instancePath(id), {
        body: {
          who: context?.who ?? deps.deviceName?.() ?? null,
          reason: context?.reason ?? "user",
          ...(context?.keepLane ? { keepLane: { branchRef: context.keepLane.branchRef } } : {}),
          ...(context?.keepChats ? { keepChats: true } : {}),
          ...(typeof context?.onlyIfRestedAt === "number" ? { onlyIfRestedAt: context.onlyIfRestedAt } : {}),
        },
      });
    },

    async listLanesWithoutComputer(): Promise<CloudLaneWithoutComputer[]> {
      let body: Record<string, unknown> | null;
      try {
        body = record(await request("GET", CLOUD_PATHS.lanesWithoutComputer));
      } catch (error) {
        // A server from before lanes without a computer has none to list.
        if (error instanceof CloudProviderError && error.status === 404) return [];
        throw error;
      }
      return Array.isArray(body?.lanes) ? body.lanes as CloudLaneWithoutComputer[] : [];
    },

    async forgetLaneWithoutComputer(laneId: string): Promise<boolean> {
      const body = record(await request("DELETE", `${CLOUD_PATHS.lanesWithoutComputer}/${encodeURIComponent(laneId)}`));
      return body?.forgotten === true;
    },

    async sleepInstance(id: string): Promise<string> {
      return statusOf(await request("POST", instancePath(id, "sleep"), { body: {}, timeoutMs: LIFECYCLE_TIMEOUT_MS }), "sleeping");
    },

    async keepIdleComputer(id: string): Promise<void> {
      await request("POST", instancePath(id, "keep"), { body: {} });
    },

    async computerStatus(id: string): Promise<CloudComputerStatus | null> {
      try {
        const body = record(await request("GET", instancePath(id, "status")));
        return body && body.instanceId === id ? body as unknown as CloudComputerStatus : null;
      } catch (error) {
        // An older server has no status read; nor does a computer it no longer knows.
        if (error instanceof CloudProviderError && error.status === 404) return null;
        throw error;
      }
    },

    async requestIdleSleep(id: string, options?: { backupReportId?: string | null; signal?: AbortSignal }): Promise<string> {
      const body = options?.backupReportId ? { backupReportId: options.backupReportId } : {};
      return statusOf(await request("POST", instancePath(id, "idle"), { body, timeoutMs: LIFECYCLE_TIMEOUT_MS, signal: options?.signal }), "sleeping");
    },

    async startInstance(id: string, options?: CloudStartOptions): Promise<string> {
      // An outside agent's wake never carries a person's message.
      const body = {
        ...(options?.origin === "mcp" ? { origin: "mcp" } : options?.adProof ? { adProof: options.adProof } : {}),
        ...(options?.cause ? { cause: options.cause } : {}),
      };
      return statusOf(await request("POST", instancePath(id, "start"), { body, timeoutMs: LIFECYCLE_TIMEOUT_MS }), "running");
    },

    async stopInstance(id: string): Promise<string> {
      return statusOf(await request("POST", instancePath(id, "stop"), { body: {}, timeoutMs: LIFECYCLE_TIMEOUT_MS }), "stopped");
    },

    async updateInstance(id, options): Promise<string> {
      const body = options?.reason === "idle" ? { reason: "idle", computerIdle: true } : {};
      return statusOf(await request("POST", instancePath(id, "update"), { body, timeoutMs: LIFECYCLE_TIMEOUT_MS }), "updating");
    },

    async checkForUpdate(id: string): Promise<CloudUpdateCheck> {
      const body = record(await request("GET", instancePath(id, "update-check")));
      const text = (value: unknown) => (typeof value === "string" && value ? value : null);
      return {
        behind: body?.behind === true,
        channel: body?.channel === "beta" ? "beta" : "stable",
        templateVersion: text(body?.templateVersion),
        targetTemplate: text(body?.targetTemplate),
        updateState: body?.updateState === "updating" || body?.updateState === "failed" ? body.updateState : null,
      };
    },

    async reportBooted(id: string, adeVersion: string | null): Promise<{ sleepWhenIdle: boolean; idleMinutes?: number }> {
      // Only the computer's own brain sends it, and that brain has every feature this build lists.
      const body = record(await request("POST", instancePath(id, "booted"), { body: { adeVersion, features: CLOUD_COMPUTER_FEATURES } }));
      // `idleMinutes`: a DAEX Cloud Mac's own idle wait (CloudBootReportResult); a Linux computer gets none.
      return { sleepWhenIdle: body?.sleepWhenIdle === true, ...(typeof body?.idleMinutes === "number" ? { idleMinutes: body.idleMinutes } : {}) };
    },

    async reportDiskUsage(id, report): Promise<void> {
      await request("POST", instancePath(id, "disk-usage"), { body: report });
    },

    async reportSustainedCpu(id, report): Promise<void> {
      await request("POST", instancePath(id, "cpu-report"), { body: report });
    },

    async reportComputerUse(id): Promise<void> {
      await request("POST", instancePath(id, "use"), { body: {} });
    },

    async resizeInstance(id, resources, options): Promise<string> {
      return statusOf(await request("POST", instancePath(id, "resize"), {
        body: {
          ...resources,
          ...(options?.computerIdle ? { computerIdle: true } : {}),
          ...(options?.origin === "auto" || options?.origin === "mcp" ? { origin: options.origin } : {}),
          ...(options?.origin === "auto" && options.launchId ? { launchId: options.launchId } : {}),
        },
        timeoutMs: LIFECYCLE_TIMEOUT_MS,
      }), "updating");
    },

    async createBackup(id: string): Promise<{ id: string | null; created: number | null; sizeBytes: number | null }> {
      const body = record(await request("POST", instancePath(id, "backups"), { body: {}, timeoutMs: BACKUP_TIMEOUT_MS }));
      return {
        id: typeof body?.id === "string" ? body.id : null,
        created: typeof body?.created === "number" ? body.created : null,
        sizeBytes: typeof body?.sizeBytes === "number" ? body.sizeBytes : null,
      };
    },

    async setAutoSleep(id, policy): Promise<void> {
      await request("PUT", instancePath(id, "auto-sleep"), { body: policy });
    },

    async addPublicPort(id, input): Promise<{ port: number; url: string }> {
      const body = record(await request("POST", instancePath(id, "public-ports"), { body: input }));
      if (typeof body?.url !== "string" || !body.url) throw new CloudProviderError(BAD_RESPONSE, "bad_response", 200);
      return { port: typeof body.port === "number" ? body.port : input.port, url: body.url };
    },

    async forkInstance(id, input, signal): Promise<CloudInstance> {
      return readInstance(await request("POST", instancePath(id, "fork"), { body: input, timeoutMs: CREATE_TIMEOUT_MS, signal }));
    },

    async signedUrl(id, input): Promise<{ url: string; expiresAt: number | null }> {
      const body = record(await request("POST", instancePath(id, "signed-url"), { body: input }));
      if (typeof body?.url !== "string" || !body.url) throw new CloudProviderError(BAD_RESPONSE, "bad_response", 200);
      return { url: body.url, expiresAt: typeof body.expiresAt === "number" ? body.expiresAt : null };
    },

    async setInstanceName(id, name): Promise<void> {
      await request("PUT", instancePath(id, "name"), { body: { name: name.slice(0, 60) } });
    },

    async startMove(id, input): Promise<CloudMoveRecord> {
      return readMoveRecord(await request("POST", instancePath(id, "move"), { body: input }));
    },

    async readMove(moveId): Promise<CloudMoveRecord> {
      return readMoveRecord(await request("GET", `${CLOUD_PATHS.moves}/${encodeURIComponent(moveId)}`));
    },

    async cancelMove(moveId): Promise<CloudMoveRecord> {
      return readMoveRecord(await request("DELETE", `${CLOUD_PATHS.moves}/${encodeURIComponent(moveId)}`));
    },

    async startCopy(id, input): Promise<CloudCopyRecord> {
      return readCopyRecord(await request("POST", instancePath(id, "copy"), { body: input }));
    },

    async readCopy(copyId): Promise<CloudCopyRecord> {
      return readCopyRecord(await request("GET", `${CLOUD_PATHS.copies}/${encodeURIComponent(copyId)}`));
    },

    async cancelCopy(copyId): Promise<CloudCopyRecord> {
      return readCopyRecord(await request("DELETE", `${CLOUD_PATHS.copies}/${encodeURIComponent(copyId)}`));
    },

    async startFree(id, freeId): Promise<CloudFreeRecord> {
      return readFreeRecord(await request("POST", instancePath(id, "free"), { body: { freeId } }));
    },

    async readFree(freeId): Promise<CloudFreeRecord> {
      return readFreeRecord(await request("GET", `${CLOUD_PATHS.frees}/${encodeURIComponent(freeId)}`));
    },

    async setInstanceMetadata(id, metadata): Promise<void> {
      await request("PUT", instancePath(id, "metadata"), { body: { metadata } });
    },

    async hasTemplate(): Promise<boolean> {
      return record(await request("GET", "/cloud/templates/current"))?.exists === true;
    },

    async exec(id, command, options): Promise<CloudExecResult> {
      const body = record(await request("POST", instancePath(id, "exec"), {
        body: { command, ...(options?.timeoutMs ? { timeoutMs: options.timeoutMs } : {}) },
        timeoutMs: (options?.timeoutMs ?? REQUEST_TIMEOUT_MS) + EXEC_RESPONSE_GRACE_MS,
        signal: options?.signal,
      }));
      return {
        exitCode: typeof body?.exitCode === "number" ? body.exitCode : -1,
        stdout: typeof body?.stdout === "string" ? body.stdout : "",
        stderr: typeof body?.stderr === "string" ? body.stderr : "",
      };
    },

    async billingCheckout(plan, cleanup): Promise<CloudCheckoutResult> {
      const body = record(await request("POST", "/cloud/billing/checkout", { body: { plan: plan ?? "plus", knowsMax: true, ...(cleanup ? { cleanup } : {}) } }));
      if (body?.url === null && (body.change === "now" || body.change === "next_period")) {
        // A downgrade with a pick: the computers ADE frees now. Without one, over the cheaper plan: what goes over.
        const over = readCloudPlanCleanup(body.cleanup);
        const freeing = Array.isArray(body.freeing) ? body.freeing.filter((id): id is string => typeof id === "string") : null;
        return { url: null, change: body.change, ...(over ? { cleanup: over } : {}), ...(freeing ? { freeing } : {}) };
      }
      if (typeof body?.url !== "string" || !body.url) throw new CloudProviderError(BAD_RESPONSE, "bad_response", 200);
      return { url: body.url };
    },

    async pickPlanCleanup(input): Promise<CloudAccountState> {
      return await request("POST", CLOUD_PATHS.billingPlanCleanup, { body: input }) as CloudAccountState;
    },

    async billingPortal(): Promise<{ url: string }> {
      const body = record(await request("POST", "/cloud/billing/portal"));
      if (typeof body?.url !== "string" || !body.url) throw new CloudProviderError(BAD_RESPONSE, "bad_response", 200);
      return { url: body.url };
    },

    async billingFreeUnlock(): Promise<CloudFreeUnlockResult> {
      const body = record(await request("POST", CLOUD_PATHS.billingFreeUnlock, { body: {} }));
      if (body?.unlocked === true) return { url: null, unlocked: true };
      if (typeof body?.url !== "string" || !body.url) throw new CloudProviderError(BAD_RESPONSE, "bad_response", 200);
      return { url: body.url, unlocked: false };
    },

    async setExtraHours(enabled: boolean): Promise<CloudAccountState> {
      return await request("POST", "/cloud/billing/extra-hours", { body: { enabled } }) as CloudAccountState;
    },

    async sponsoredIndex(input: CloudSponsoredIndexRequest): Promise<CloudSponsoredIndexAnswer> {
      const body = record(await request("POST", CLOUD_PATHS.sponsoredIndex, { body: input, timeoutMs: 15_000 }));
      const pick = readCloudSponsoredPick(body?.pick);
      // The reason is only a word for the agent's message; any string the server sends is shown as is.
      return pick ? { pick } : { pick: null, ...(typeof body?.reason === "string" ? { reason: body.reason as CloudSponsoredIndexAnswer["reason"] } : {}) };
    },

    async readReferral(): Promise<CloudReferralSummary> {
      const referral = readCloudReferralSummary(await request("GET", CLOUD_PATHS.referrals));
      if (!referral) throw new CloudProviderError(BAD_RESPONSE, "bad_response", 200);
      return referral;
    },

    async redeemInvite(code: string): Promise<CloudInviteRedeemResult> {
      const body = record(await request("POST", CLOUD_PATHS.referralsRedeem, { body: { code } }));
      const referral = readCloudReferralSummary(body?.referral);
      if (body?.result !== "accepted" || !referral) throw new CloudProviderError(BAD_RESPONSE, "bad_response", 200);
      return { result: "accepted", rewarded: body.rewarded === true, referral };
    },

    async listSavedChats(args): Promise<CloudSavedChatList> {
      const query = new URLSearchParams();
      if (args.machineKey) query.set("machine", args.machineKey);
      if (args.projectKey) query.set("project", args.projectKey);
      if (args.limit) query.set("limit", String(args.limit));
      if (args.cursor) query.set("cursor", args.cursor);
      try {
        return await request("GET", `${cloudSavedChatsUrl("")}?${query.toString()}`) as CloudSavedChatList;
      } catch (error) {
        // 404 is this account being off the access list: no chats, not a failure.
        if (error instanceof CloudProviderError && error.status === 404) return { chats: [], nextCursor: null };
        throw error;
      }
    },

    async readSavedChat(args): Promise<CloudSavedChatPage | null> {
      const query = new URLSearchParams();
      if (args.before != null) query.set("before", String(args.before));
      if (args.limit) query.set("limit", String(args.limit));
      const suffix = query.toString();
      try {
        return await request("GET", `${cloudSavedChatUrl("", args.machineKey, args.chatId)}${suffix ? `?${suffix}` : ""}`) as CloudSavedChatPage;
      } catch (error) {
        if (error instanceof CloudProviderError && error.status > 0) {
          deps.logger?.warn("cloud.saved_chat_read_failed", { status: error.status });
          return null;
        }
        throw error;
      }
    },

    async deleteSavedChat(args): Promise<void> {
      await request("DELETE", cloudSavedChatUrl("", args.machineKey, args.chatId));
    },

    async deleteSavedChatsForLane(args): Promise<void> {
      await request("DELETE", cloudSavedChatLaneUrl("", args.machineKey, args.laneId));
    },

    async settleSavedChats(args): Promise<{ ok: true; chatIds: string[]; settledAt: string | null }> {
      return await request("POST", `${CLOUD_PATHS.chats}/${encodeURIComponent(args.machineKey)}/settle`, {
        body: { chatIds: args.chatIds, settled: args.settled },
      }) as { ok: true; chatIds: string[]; settledAt: string | null };
    },

    async phoneState(input?: { chat?: string }): Promise<CloudPhoneState> {
      return await request("GET", input?.chat ? `${CLOUD_PATHS.phone}?chat=${encodeURIComponent(input.chat)}` : CLOUD_PATHS.phone) as CloudPhoneState;
    },

    async phoneChat(input: { phoneId: string; chatId: string }): Promise<void> {
      await request("POST", CLOUD_PATHS.phoneChat, { body: { phoneId: input.phoneId, chatId: input.chatId } });
    },

    async phoneStart(input): Promise<CloudPhoneStart> {
      // `providers`: the phones this brain can drive; a server picks Revyl only for a brain that names it.
      // `launchValues`: this brain passes launch arguments and env values to every provider's launch.
      return await request("POST", CLOUD_PATHS.phone, { body: { ...(input.device ? { device: input.device } : {}), ...(input.attach ? { attach: true } : {}), ...(input.needs?.length ? { needs: input.needs } : {}), ...(input.builds?.length ? { builds: input.builds } : {}), ...(input.missing ? { missing: input.missing } : {}), providers: CLOUD_PHONE_PROVIDERS, launchValues: true } }) as CloudPhoneStart;
    },

    async macView(id, input): Promise<CloudMacViewLink | null> {
      let answer: unknown;
      try {
        answer = await request("POST", cloudInstanceMacViewPath(id), { body: { control: input?.control === true } });
      } catch (error) {
        // An older server has no Mac screen route.
        if (error instanceof CloudProviderError && error.status === 404) return null;
        throw error;
      }
      const link = cloudMacViewLinkOf(answer);
      if (!link) throw new CloudProviderError(BAD_RESPONSE, "bad_response", 200);
      return link;
    },

    async phoneView(input): Promise<CloudPhoneView> {
      return await request("POST", CLOUD_PATHS.phoneView, { body: { control: input.control } }) as CloudPhoneView;
    },

    async setPhoneProvider(provider: CloudPhoneProviderChoice): Promise<{ ok: true; provider: CloudPhoneProviderChoice }> {
      const answer = record(await request("POST", CLOUD_PATHS.phoneProvider, { body: { provider } }));
      const picked = answer?.provider;
      if (answer?.ok !== true || (picked !== "auto" && picked !== "nomac" && picked !== "revyl")) throw new CloudProviderError(BAD_RESPONSE, "bad_response", 200);
      return { ok: true, provider: picked };
    },

    async phoneStop(input?: { phoneId?: string }): Promise<{ stopped: boolean }> {
      const answer = record(await request("DELETE", input?.phoneId ? `${CLOUD_PATHS.phone}?phoneId=${encodeURIComponent(input.phoneId)}` : CLOUD_PATHS.phone));
      return { stopped: answer?.stopped === true };
    },

    async phoneCall(input: CloudPhoneCallRequest, options?: { timeoutMs?: number }): Promise<{ status: number; type: string | null; body: Buffer }> {
      const base = deps.baseUrl()?.replace(/\/+$/, "");
      if (!base) throw new CloudProviderError(`${BRAND.NAME}'s account service isn't set up on this computer.`, "network", 0);
      const token = await accountToken();
      let response: Response;
      try {
        response = await fetcher(`${base}${CLOUD_PATHS.phoneCall}`, {
          method: "POST",
          headers: { accept: "*/*", authorization: `Bearer ${token}`, "content-type": "application/json" },
          body: JSON.stringify(input),
          signal: AbortSignal.timeout(options?.timeoutMs ?? 150_000),
          redirect: "error",
        });
        // Bytes as they are: a screenshot's PNG, a recording's video, or JSON.
        return { status: response.status, type: response.headers.get("content-type"), body: Buffer.from(await response.arrayBuffer()) };
      } catch (error) {
        throw markExpected(
          new CloudProviderError(`Could not reach ${BRAND.CLOUD_NAME}: ${error instanceof Error ? error.message : String(error)}`, "network", 0),
          "network",
        );
      }
    },
  };
}
