import { getMachineProviderInstanceStore } from "../../../../../ade-cli/src/services/providerInstances/providerInstanceStore";
import { getProviderRuntimeHealth } from "../ai/providerRuntimeHealth";
import type { Logger } from "../logging/logger";
import type { TurnFailureKind } from "./turnFailure";
import { getErrorMessage, nowIso } from "../shared/utils";
import { pickAlternateInstanceForLimitedChat } from "../usage/accountBalance";
import { BRAND } from "../../../shared/brand";
import {
  detectableFallbackTriggers,
  emptyFallbackChainState,
  FALLBACK_CHAIN_TRIGGERS,
  FALLBACK_TRIGGER_COPY,
  fallbackAllowedStepProviders,
  fallbackChainTriggers,
  FALLBACK_CHAIN_RETRY_MS,
  FALLBACK_CHAIN_RETRY_TEXT,
  FALLBACK_PROVIDER_TRAITS,
  fallbackChainUnsupportedReason,
  fallbackChatProviderId,
  fallbackModelKey,
  fallbackModelLabel,
  fallbackRunKey,
  fallbackRunSkip,
  fallbackStateForEditedChain,
  fallbackStateForNewChain,
  fallbackStepLabel,
  fallbackStepProviderRefusal,
  isEmptyFallbackChainState,
  missingFallbackAccountEmail,
  missingFallbackAccountId,
  normalizeFallbackChainInput,
  parseFallbackChain,
  parsePortableFallbackPlace,
  providerReportsUsageLimit,
  withLimitedRun,
  type AgentChatFallbackChain,
  type AgentChatFallbackChainState,
  type AgentChatFallbackChainView,
  type AgentChatFallbackModelRef,
  type AgentChatFallbackSkip,
  type AgentChatFallbackChainInput,
  type AgentChatFallbackStep,
  type AgentChatGetFallbackChainArgs,
  type FallbackFailureTrigger,
  type FallbackChainInputContext,
  type AgentChatPortableFallbackPlace,
  type AgentChatSetFallbackChainArgs,
} from "../../../shared/chatFallbackChain";
import { resolveUsageLimitResumeState, sessionAutoContinueAtUsageLimit } from "../../../shared/chatAutoResume";
import { isMovedAwayChatError } from "../../../shared/crossMachineMoveLock";
import { AdeExpectedError } from "../../../shared/expectedError";
import { getModelById, resolveModelAlias, resolveProviderGroupForModel, type ModelDescriptor } from "../../../shared/modelRegistry";
import type {
  AgentChatEvent,
  AgentChatProvider,
  AgentChatRuntimeActor,
  AgentChatSendArgs,
  AgentChatSession,
  AgentChatUpdateSessionArgs,
  AgentChatUsageLimitAlternateAccount,
  AgentChatUsageLimitResume,
} from "../../../shared/types/chat";
import {
  isProviderInstanceProvider,
  providerAccountDisplayName,
  type ProviderInstance,
} from "../../../shared/types/providerInstances";
import type { UsageSnapshot, UsageWindow } from "../../../shared/types/usage";
import { usageLimitResumeProviderLabel } from "../../../shared/usageLimitResumePresentation";

/**
 * Chats waiting for the limited turn to end before they move accounts, or
 * (`kind: "chain"`) down their fallback chain.
 * One limit can arm twice (Claude reports it as a rate-limit event and as a
 * result error), so the queue and the in-flight set make a move run once.
 */
export type PendingUsageLimitMove = {
  turnId: string | null;
  fallbackTimer: ReturnType<typeof setTimeout> | null;
} & (
  | { kind: "account"; alternate: AgentChatUsageLimitAlternateAccount }
  | { kind: "chain"; limitedModelKey: string; failure?: FallbackFailure }
);

/** A trigger other than a usage limit: no reset is published, so it counts for `FALLBACK_CHAIN_RETRY_MS`. */
export type FallbackFailure = FallbackFailureTrigger;

/**
 * Which chain trigger a failed turn's kind (`turnFailureKind`: Codex's typed
 * error, the runtime's category, then the error's words) is. Any other kind
 * (a tool error, a context overflow, a lost thread, a network blip, a busy
 * thread) is no trigger. A usage limit has its own path
 * (`armUsageLimitAutoResume`).
 */
const KIND_TRIGGERS: Partial<Record<TurnFailureKind, FallbackFailure>> = {
  server_overloaded: "overloaded",
  model_unavailable: "model_unavailable",
  budget: "budget",
  // A sign-in refused, and a plan or policy that does not include the model.
  permission: "access",
  plan: "access",
  cli_missing: "cli_missing",
};

export function fallbackTriggerOfFailure(kind: TurnFailureKind | null | undefined): FallbackFailure | null {
  return kind ? KIND_TRIGGERS[kind] ?? null : null;
}

/**
 * How a session update treats the fallback chain. A person's or an agent's
 * update (`updateSession`) removes the chain on a model change and releases
 * a usage-limit hold itself; the chain's own move keeps the chain, releases
 * the limit after its account move, and lands on the step's account.
 */
export type SessionUpdatePolicy = {
  keepsChain: boolean;
  releasesLimit: boolean;
  /** A move to another provider lands on this account (Claude and Codex) instead of that provider's default. */
  instanceId?: string | null;
  /** Refused (`FallbackChainMoveSupersededError`) when the chat's chain is no longer this one. */
  expectedChain?: AgentChatFallbackChain | null;
  /** A return only: the stored API key the chat ran on before the chain moved it (a provider change drops one). */
  credentialId?: string | null;
};

/** A chain move a newer chain save or a model change overtook: it changes nothing more. */
export class FallbackChainMoveSupersededError extends Error {
  constructor() {
    super("The fallback chain changed while its move ran.");
    this.name = "FallbackChainMoveSupersededError";
  }
}

/** The parts of a chat-service session the fallback chain reads and writes. */
export type ChatFallbackChainSession = {
  session: AgentChatSession;
  closed: boolean;
  deleted: boolean;
  turnAcceptedAt?: string | null;
  usageLimitQueueHold?: boolean;
  usageLimitHeldSteers?: readonly unknown[];
  usageLimitResume?: AgentChatUsageLimitResume | null;
  /**
   * CTO only: the chain was just carried over for the CTO's main model, and
   * the next ensure's reconcile onto that model keeps it (it is not a
   * person's pick). Persisted with the chat; any chain set or removed clears it.
   */
  ctoChainAdoptedAwaitingReconcile?: boolean;
};

type AccountBalanceLoads = Parameters<typeof pickAlternateInstanceForLimitedChat>[0]["loadByInstanceId"];

export type ChatFallbackChainDeps<M extends ChatFallbackChainSession> = {
  logger: Logger;
  persistChatState: (managed: M) => unknown;
  emitChatEvent: (managed: M, event: AgentChatEvent) => void;
  emitTransientChatEnvelope: (sessionId: string, event: AgentChatEvent) => void;
  ensureManagedSession: (sessionId: string) => M;
  assertChatRuntimeOwnedHere: (sessionId: string, action: string) => void;
  /** The service's session update, with the chain's policy. */
  applySessionUpdate: (args: AgentChatUpdateSessionArgs, policy: SessionUpdatePolicy) => Promise<unknown>;
  /** Every check a model switch makes before it commits (the same gate `updateSession` runs). Throws when refused. */
  assertModelSwitchAllowed: (managed: M, modelId: string) => Promise<void>;
  /** The permission ceiling `updateSession` applies to an agent's model change. Throws its refusal. */
  assertAgentModelSwitchCeiling: (managed: M, actor: AgentChatRuntimeActor, modelId: string) => void;
  moveChatToAccount: (
    managed: M,
    instanceId: string,
  ) => Promise<{ ok: true; from: ProviderInstance; to: ProviderInstance } | { ok: false; message: string }>;
  sendMessage: (args: AgentChatSendArgs) => Promise<unknown>;
  releaseUsageLimitQueue: (managed: M, args: { reason: string; continueText: string | null }) => Promise<void>;
  clearUsageLimitHold: (managed: M, reason: string) => Promise<void>;
  publishUsageLimitResumeArm: (
    managed: M,
    turnId: string | null | undefined,
    alternate: AgentChatUsageLimitAlternateAccount | null,
    /** `retryAtMs`: when to try again for a failure with no published reset. */
    options?: { stop?: boolean; retryAtMs?: number },
  ) => void;
  readUsageLimitAlternate: (managed: M) => AgentChatUsageLimitAlternateAccount | null;
  /** Runs a queued move once the limited turn has ended (the service's, shared with the account move). */
  runPendingUsageLimitMove: (managed: M) => void;
  /** How long a queued move waits for the limited turn's done event. */
  usageLimitMoveWaitMs: number;
  resolveSessionInstance: (managed: M) => ProviderInstance | null;
  usageLimitResetAtMs: (managed: M) => number | null;
  dismissClaudeSessionQuota: (managed: M) => void;
  runtimeMidTurn: (managed: M) => boolean;
  usageLimitHoldsQueue: (managed: M) => boolean;
  /** A cross-machine move holds this chat now. */
  hasCrossMachineMoveLock: (sessionId: string) => boolean;
  getAccountUsage: () => {
    getUsageSnapshot: () => Pick<UsageSnapshot, "windows" | "accounts">;
    getAccountBalanceLoad: (provider: "claude" | "codex") => AccountBalanceLoads;
  } | null;
  detectAuth: () => Promise<ReadonlyArray<{ type: string; cli?: string }>>;
  /**
   * Whether `provider` can run a chat here at all: it lists models on this
   * machine (the same check a chat moved here gets). Rejects when the check
   * itself could not finish.
   */
  providerSetUpHere: (provider: AgentChatProvider) => Promise<boolean>;
  /** Whether a Custom provider or a stored key can launch `provider` on this machine. */
  launchRouteUsableHere: (provider: AgentChatProvider, route: { presetId?: string | null; credentialId?: string | null }) => boolean;
  /**
   * Why a saved move must not run by itself after a restart (Continue after
   * restart off, work older than its window, a question open), or null when
   * it may: the rule a restart's continue follows. `since` is when the limit hit.
   */
  restartHoldFor: (managed: M, since: string) => string | null;
  providerAccountEmail: (provider: string, instanceId: string | null | undefined) => string | null;
  localProviderAccountByEmail: (provider: string, email: string) => string | null;
  currentDefaultInstanceId: (provider: string) => string | undefined;
  requestedAccountId: (provider: string, requested: string | null | undefined) => string | undefined;
  validateReasoningEffort: (args: { provider: string; effort: string; descriptor: ModelDescriptor }) => string | null;
  rememberBoundedId: (set: Set<string>, value: string | null | undefined, limit?: number) => void;
  compactOnlyTurns: ReadonlyMap<string, unknown>;
  lastTurnIdBySession: ReadonlyMap<string, string>;
  pendingUsageLimitMoves: Map<string, PendingUsageLimitMove>;
  usageLimitMoveInFlight: Set<string>;
  usageLimitHandoffInFlight: ReadonlySet<string>;
  accountSwitchesInFlight: ReadonlyMap<string, unknown>;
  /** Accounts each chat moved away from at a limit, so Smart balance does not move it back. */
  usageLimitMovedFrom: Map<string, Set<string>>;
  /** Limited turns whose chat already moved; a late arm for one is not a new limit. */
  usageLimitMovedTurnIds: Set<string>;
  /** Content-free product analytics hook: a chain saved or cleared, a move made or failed. */
  onFallbackChainOutcome?: (event: {
    action: "set" | "moved";
    outcome: "enabled" | "disabled" | "completed" | "failed";
    provider: AgentChatProvider;
  }) => void;
};

/** Model, effort and account a fallback move lands on (a step, or the model the chain returns to). */
type FallbackTarget = {
  provider: AgentChatProvider;
  modelId: string;
  reasoningEffort: string | null;
  /** Claude and Codex: the account to run on; null elsewhere. */
  instanceId: string | null;
  /** A return only: the Custom provider and stored key the left model ran through. */
  presetId?: string | null;
  credentialId?: string | null;
  label: string;
};

/**
 * A chat's fallback chain at work: at a usage limit the chat moves down its
 * own backup models (`moveDown`), goes back to the model it left once that
 * limit resets (`maybeReturn`), and the chain is read and set here
 * (`get`/`set`). The service keeps one-line hooks into it.
 */
export function createChatFallbackChain<M extends ChatFallbackChainSession>(deps: ChatFallbackChainDeps<M>) {
  const {
    logger,
    persistChatState,
    emitChatEvent,
    emitTransientChatEnvelope,
    resolveSessionInstance,
    pendingUsageLimitMoves,
    usageLimitMoveInFlight,
    compactOnlyTurns,
  } = deps;

  /** Chats whose return to their own model is running now. */
  const fallbackReturnsInFlight = new Set<string>();
  /** Limited turns the chain's end already answered (wait or stop). */
  const fallbackChainEndedTurnIds = new Set<string>();
  /**
   * Chats whose chain ended in `wait` after a failure that is not a limit
   * and armed its one retry. A second such failure before a turn completes
   * ends as `stop`: with no reset to wait for, retrying every 30 minutes
   * would never end. In memory: a restart allows one more retry at most.
   */
  const failureRetryArmed = new Set<string>();

  /**
   * Whether a usage limit on this chat moves it down its chain. Never a chat
   * that cannot carry one (`fallbackChainUnsupportedReason`). Don't continue
   * does not stop it (as it does not stop Smart balance); it still governs a
   * `wait` end, which arms through the ordinary path.
   */
  const applies = (managed: M): boolean =>
    Boolean(managed.session.fallbackChain?.steps.length) && !fallbackChainUnsupportedReason(managed.session);

  const sessionModelKey = (managed: M): string =>
    fallbackModelKey(managed.session.provider, managed.session.modelId ?? null, managed.session.model);

  /** The provider account the chat runs on now (null instance for providers with one account). */
  const sessionRun = (managed: M): { provider: AgentChatProvider; instanceId: string | null } => ({
    provider: managed.session.provider,
    instanceId: isProviderInstanceProvider(managed.session.provider)
      ? resolveSessionInstance(managed)?.id ?? managed.session.instanceId?.trim() ?? null
      : null,
  });

  const readInstance = (instanceId: string): ProviderInstance | null => {
    try {
      return getMachineProviderInstanceStore().get(instanceId);
    } catch {
      return null;
    }
  };

  const accountLabel = (provider: string, instanceId: string): string | null => {
    if (!isProviderInstanceProvider(provider)) return null;
    const instance = readInstance(instanceId);
    return instance ? providerAccountDisplayName(instance) : null;
  };

  /** Writes the chain's state, persists, and patches every client viewing the chat. */
  const setState = (managed: M, next: AgentChatFallbackChainState | null): void => {
    managed.session.fallbackChainState = next && !isEmptyFallbackChainState(next) ? next : null;
    persistChatState(managed);
    emitTransientChatEnvelope(managed.session.id, {
      type: "session_meta_updated",
      fallbackChainState: managed.session.fallbackChainState,
    });
  };

  const setPendingMove = (managed: M, pendingMove: AgentChatFallbackChainState["pendingMove"]): void => {
    const state = managed.session.fallbackChainState ?? emptyFallbackChainState();
    if (!pendingMove && !state.pendingMove) return;
    setState(managed, { ...state, pendingMove });
  };

  /** A limit this chain's end already answered: a second report of it is not a new limit. */
  const endAnsweredTurn = (turnId: string | null | undefined): boolean =>
    Boolean(turnId && fallbackChainEndedTurnIds.has(turnId));

  /**
   * A restart cut off a limited turn with a chain move waiting: the move (run
   * on load) continues the task on the next model, so a restart continue
   * would send a second one, first into the limited model.
   */
  const pendingMoveOwnsRestart = (managed: M): boolean => {
    const chainMove = managed.session.fallbackChainState?.pendingMove;
    return Boolean(chainMove && applies(managed) && chainMove.limitedModelKey === sessionModelKey(managed));
  };

  /**
   * Queues the move for when the limited turn ends, the way the account move
   * waits: the runtime it stops must not still be writing the thread.
   */
  const queueMove = (managed: M, turnId: string | null, failure: FallbackFailure | null = null): void => {
    const turnActive = managed.session.status === "active";
    const fallbackTimer = turnActive
      ? setTimeout(() => deps.runPendingUsageLimitMove(managed), deps.usageLimitMoveWaitMs)
      : null;
    fallbackTimer?.unref?.();
    // The move sends the queue on the next model (`releaseUsageLimitQueue`).
    managed.usageLimitQueueHold = true;
    const limitedModelKey = sessionModelKey(managed);
    pendingUsageLimitMoves.set(managed.session.id, {
      kind: "chain",
      turnId,
      fallbackTimer,
      limitedModelKey,
      ...(failure ? { failure } : {}),
    });
    setPendingMove(managed, { turnId, since: nowIso(), limitedModelKey, ...(failure ? { failure } : {}) });
    if (!turnActive) deps.runPendingUsageLimitMove(managed);
  };

  /**
   * A turn failed for a reason other than a usage limit. When the chat's
   * chain has that trigger on, the chat moves down it the way it does at a
   * limit (the same queue, guards and continue); otherwise nothing happens.
   * Never while a limit or another move already owns the chat. Returns
   * whether a move was queued.
   */
  const onTurnFailed = (managed: M, turnId: string | null, failure: FallbackFailure): boolean => {
    const chain = managed.session.fallbackChain;
    if (!chain || !applies(managed) || managed.closed || managed.deleted) return false;
    if (!fallbackChainTriggers(chain).includes(failure)) return false;
    const sessionId = managed.session.id;
    if (
      pendingUsageLimitMoves.has(sessionId)
      || usageLimitMoveInFlight.has(sessionId)
      || deps.usageLimitHandoffInFlight.has(sessionId)
      || deps.accountSwitchesInFlight.has(sessionId)
      || fallbackReturnsInFlight.has(sessionId)
    ) return false;
    if (deps.hasCrossMachineMoveLock(sessionId)) return false;
    if (turnId && (endAnsweredTurn(turnId) || deps.usageLimitMovedTurnIds.has(turnId))) return false;
    logger.info("agent_chat.fallback_chain_failure", { sessionId, failure });
    queueMove(managed, turnId, failure);
    return true;
  };

  /** Lets the held queue go after a failure (not a limit) the chain did not move on. */
  const releaseAfterFailure = async (managed: M): Promise<void> => {
    await releaseHoldWithoutContinue(managed).catch((error) => {
      logger.warn("agent_chat.fallback_chain_release_failed", { sessionId: managed.session.id, error: getErrorMessage(error) });
    });
  };

  /**
   * The chain is gone (a model a person or an agent picked), so a move queued
   * down it goes too. An account move waiting in the same queue is left alone.
   */
  const dropPendingMove = (managed: M): void => {
    const pending = pendingUsageLimitMoves.get(managed.session.id);
    if (pending?.kind !== "chain") return;
    if (pending.fallbackTimer) clearTimeout(pending.fallbackTimer);
    pendingUsageLimitMoves.delete(managed.session.id);
  };

  /** A move a restart interrupted: the limited turn is over, so it runs now. */
  const resumePersistedMove = (managed: M): void => {
    const pending = managed.session.fallbackChainState?.pendingMove;
    if (!pending || managed.closed || managed.deleted) return;
    if (pendingUsageLimitMoves.has(managed.session.id) || usageLimitMoveInFlight.has(managed.session.id)) return;
    if (!applies(managed) || pending.limitedModelKey !== sessionModelKey(managed)) {
      setPendingMove(managed, null);
      return;
    }
    // The move continues the task by itself, so it follows the rule a
    // restart's continue does. Held work stays paused at its limit: the limit
    // is shown and nothing runs until the person acts.
    const hold = deps.restartHoldFor(managed, pending.since);
    if (hold) {
      logger.info("agent_chat.fallback_chain_resume_held", { sessionId: managed.session.id, hold });
      setPendingMove(managed, null);
      // A failure that is not a limit leaves nothing to pause at.
      if (pending.failure) {
        void releaseAfterFailure(managed);
        return;
      }
      if (!pending.turnId || !compactOnlyTurns.has(pending.turnId)) {
        deps.publishUsageLimitResumeArm(managed, pending.turnId, null, { stop: true });
      }
      return;
    }
    managed.usageLimitQueueHold = true;
    pendingUsageLimitMoves.set(managed.session.id, {
      kind: "chain",
      turnId: pending.turnId,
      fallbackTimer: null,
      limitedModelKey: pending.limitedModelKey,
      ...(pending.failure ? { failure: pending.failure } : {}),
    });
    deps.runPendingUsageLimitMove(managed);
  };

  /** Lets the held queue run where the chat is now, with no continue of its own. */
  const releaseHoldWithoutContinue = async (managed: M): Promise<void> => {
    if (managed.usageLimitHeldSteers?.length) {
      await deps.releaseUsageLimitQueue(managed, { reason: "fallback_chain", continueText: null });
      return;
    }
    await deps.clearUsageLimitHold(managed, "fallback_chain");
  };

  const runMove = (managed: M, pending: Extract<PendingUsageLimitMove, { kind: "chain" }>): void => {
    const sessionId = managed.session.id;
    const { turnId } = pending;
    usageLimitMoveInFlight.add(sessionId);
    const progress = { switched: false };
    const failure = pending.failure ?? null;
    void moveDown(managed, turnId, pending.limitedModelKey, failure ? { failure } : {}, progress).catch(async (error) => {
      if (isMovedAwayChatError(error)) {
        const retry = { ...pending, fallbackTimer: setTimeout(() => deps.runPendingUsageLimitMove(managed), 0) };
        retry.fallbackTimer.unref?.();
        pendingUsageLimitMoves.set(sessionId, retry);
        return;
      }
      logger.warn("agent_chat.fallback_chain_move_failed", { sessionId, error: getErrorMessage(error), switched: progress.switched });
      deps.onFallbackChainOutcome?.({ action: "moved", outcome: "failed", provider: managed.session.provider });
      setPendingMove(managed, null);
      // The chat already runs on the next model: the limit no longer holds
      // it, so the queue is let go rather than armed to resume the old one.
      // A failure that is not a limit has no limit to arm a resume for either.
      if (progress.switched || failure) {
        await releaseAfterFailure(managed);
        return;
      }
      if (!turnId || !compactOnlyTurns.has(turnId)) deps.publishUsageLimitResumeArm(managed, turnId, null);
    }).finally(() => {
      usageLimitMoveInFlight.delete(sessionId);
    });
  };

  /** Why a provider cannot take the chat on this machine now, or null when it can (as far as DAEX can tell). */
  const providerUnavailable = async (provider: AgentChatProvider): Promise<string | null> => {
    const id = fallbackChatProviderId(provider);
    const health = id && id !== "opencode" ? getProviderRuntimeHealth(id) : null;
    if (health?.state === "auth-failed") return `${usageLimitResumeProviderLabel(provider)} is not signed in on this machine`;
    // A provider with no setup here (no key, no sign-in, disabled) would take
    // the switch and then fail to start, stranding the chain on it. Claude
    // and Codex are checked by account in `resolveStep`.
    if (!isProviderInstanceProvider(provider)) {
      const setUp = await deps.providerSetUpHere(provider).catch((error) => {
        logger.warn("agent_chat.fallback_chain_provider_check_failed", { provider, error: getErrorMessage(error) });
        return true;
      });
      if (!setUp) return `${usageLimitResumeProviderLabel(provider)} is not set up on this machine`;
    }
    // Providers that run only through their own CLI: no CLI here, no chat.
    if (id && FALLBACK_PROVIDER_TRAITS[id].needsOwnCli) {
      const auth = await deps.detectAuth().catch((error) => {
        logger.warn("agent_chat.fallback_chain_auth_probe_failed", { provider, error: getErrorMessage(error) });
        return null;
      });
      if (auth && !auth.some((entry) => entry.type === "cli-subscription" && entry.cli === provider)) {
        return `${usageLimitResumeProviderLabel(provider)} is not installed or not signed in on this machine`;
      }
    }
    return null;
  };

  /**
   * Resolves one step into the model and account it would run on, or why it
   * is skipped. Nothing changes here; the switch itself can still refuse.
   */
  const resolveStep = async (
    managed: M,
    step: AgentChatFallbackStep,
    stepIndex: number,
    limitedKey: string,
    limitedModelKey: string,
    state: AgentChatFallbackChainState,
    failure: FallbackFailure | null = null,
  ): Promise<{ ok: true; target: FallbackTarget } | { ok: false; skip: AgentChatFallbackSkip }> => {
    const label = fallbackStepLabel(step, (id) => accountLabel(step.provider, id));
    const skip = (reason: AgentChatFallbackSkip["reason"], detail: string) =>
      ({ ok: false as const, skip: { stepIndex, label, reason, detail } });
    const descriptor = getModelById(step.modelId) ?? resolveModelAlias(step.modelId);
    if (!descriptor) return skip("unknown_model", "that model is not in this machine's model list");
    const provider = resolveProviderGroupForModel(descriptor);
    const modelKey = fallbackModelKey(provider, descriptor.id, null);
    // A chain saved before the rule (or carried from elsewhere) can still name one.
    const refused = fallbackStepProviderRefusal(managed.session, provider);
    if (refused) return skip("unavailable", refused);
    const unavailable = await providerUnavailable(provider);
    if (unavailable) return skip("unavailable", unavailable);
    // Read after the wait: a backup whose limit reset meanwhile can run.
    const nowMs = Date.now();
    let instanceId: string | null = null;
    if (isProviderInstanceProvider(provider)) {
      const store = getMachineProviderInstanceStore();
      // An account this model may run on now (not the one it just hit a limit on).
      const live = (id: string) => !fallbackRunSkip({
        provider, instanceId: id, modelKey, limitedKey, limitedModelKey, limited: state.limited, nowMs, failure,
      });
      if (step.account?.kind === "account") {
        const instance = readInstance(step.account.instanceId);
        if (!instance || instance.provider !== provider || !instance.signedIn) {
          return skip("account_signed_out", "that account is signed out or not on this machine");
        }
        instanceId = instance.id;
      } else if (step.account?.kind === "most_room") {
        const signedIn = store.list(provider).filter((instance) => instance.signedIn && !instance.sameLoginAs && live(instance.id));
        let picked: string | null = null;
        const usage = deps.getAccountUsage();
        if (usage && signedIn.length > 1) {
          const snapshot = usage.getUsageSnapshot();
          const windowsByAccountId = new Map<string, UsageWindow[]>();
          for (const window of snapshot.windows ?? []) {
            if (window.provider !== provider || !window.accountId) continue;
            windowsByAccountId.set(window.accountId, [...(windowsByAccountId.get(window.accountId) ?? []), window]);
          }
          picked = pickAlternateInstanceForLimitedChat({
            provider,
            // Blocks nothing: the limited account is already filtered out.
            currentInstanceId: "\u0000none",
            instances: signedIn,
            accounts: (snapshot.accounts ?? []).filter((account) => account.provider === provider),
            windowsByAccountId,
            nowMs,
            loadByInstanceId: usage.getAccountBalanceLoad(provider),
          })?.instanceId ?? null;
        }
        // No reading to rank by: the default account when it is free, else any free one.
        const defaultId = deps.currentDefaultInstanceId(provider);
        picked ??= signedIn.find((instance) => instance.id === defaultId)?.id ?? signedIn[0]?.id ?? null;
        if (!picked) return skip("no_account_with_room", `no other ${usageLimitResumeProviderLabel(provider)} account has room`);
        instanceId = picked;
      } else {
        const defaultId = deps.currentDefaultInstanceId(provider) ?? null;
        const instance = defaultId ? readInstance(defaultId) : null;
        if (!instance?.signedIn) return skip("account_signed_out", `${usageLimitResumeProviderLabel(provider)} is not signed in on this machine`);
        instanceId = instance.id;
      }
    }
    const blocked = fallbackRunSkip({ provider, instanceId, modelKey, limitedKey, limitedModelKey, limited: state.limited, nowMs, failure });
    if (blocked) return skip(blocked.reason, blocked.detail);
    return {
      ok: true,
      target: {
        provider,
        modelId: descriptor.id,
        reasoningEffort: step.reasoningEffort ?? null,
        instanceId,
        label: fallbackModelLabel(provider, descriptor.id),
      },
    };
  };

  /**
   * Puts the chat on a target model and account through the ordinary switch
   * (MCP checks, transcript replay, runtime teardown), so a refusal there
   * leaves the chat as it was. Same provider and a new account: the switch's
   * own checks run first, then the thread moves to that account, then the
   * model switches (and on a refusal the thread moves back). Throws when
   * refused, and `FallbackChainMoveSupersededError` when `chain` stopped
   * being the chat's chain on the way.
   */
  const applyTarget = async (managed: M, target: FallbackTarget, chain: AgentChatFallbackChain): Promise<void> => {
    const sessionId = managed.session.id;
    const sameProvider = managed.session.provider === target.provider;
    const movesAccount = sameProvider && Boolean(target.instanceId) && resolveSessionInstance(managed)?.id !== target.instanceId;
    if (movesAccount) {
      // A refusal the switch would make must come before the account moves.
      await deps.assertModelSwitchAllowed(managed, target.modelId);
      if (managed.session.fallbackChain !== chain) throw new FallbackChainMoveSupersededError();
    }
    let movedFrom: string | null = null;
    if (movesAccount && target.instanceId) {
      const moved = await deps.moveChatToAccount(managed, target.instanceId);
      if (!moved.ok) throw new Error(moved.message);
      movedFrom = moved.from.id;
    }
    try {
      if (managed.session.fallbackChain !== chain) throw new FallbackChainMoveSupersededError();
      // The step's effort, or null for that model's own default: never the
      // effort the limited model ran at.
      await deps.applySessionUpdate({
        sessionId,
        modelId: target.modelId,
        reasoningEffort: target.reasoningEffort,
        ...(target.presetId ? { presetId: target.presetId } : {}),
      }, {
        keepsChain: true,
        releasesLimit: false,
        expectedChain: chain,
        ...(sameProvider ? {} : { instanceId: target.instanceId }),
        ...(target.credentialId ? { credentialId: target.credentialId } : {}),
      });
    } catch (error) {
      // The model did not switch: the thread goes back to the account it was on.
      if (movedFrom && managed.session.provider === target.provider && resolveSessionInstance(managed)?.id === target.instanceId) {
        const back = await deps.moveChatToAccount(managed, movedFrom).catch((revertError: unknown) => ({
          ok: false as const,
          message: getErrorMessage(revertError),
        }));
        if (!back.ok) {
          logger.warn("agent_chat.fallback_chain_account_revert_failed", { sessionId, error: back.message });
        }
      }
      throw error;
    }
  };

  const modelRefOf = (managed: M): AgentChatFallbackModelRef => {
    const run = sessionRun(managed);
    return {
      provider: managed.session.provider,
      modelId: managed.session.modelId ?? null,
      model: managed.session.model,
      reasoningEffort: managed.session.reasoningEffort ?? null,
      instanceId: run.instanceId,
      ...(managed.session.presetId?.trim() ? { presetId: managed.session.presetId.trim() } : {}),
      ...(managed.session.credentialId?.trim() ? { credentialId: managed.session.credentialId.trim() } : {}),
      label: fallbackModelLabel(managed.session.provider, managed.session.modelId ?? null, managed.session.model),
    };
  };

  /** Lines for a notice's detail: which steps were skipped and why. */
  const skipLines = (skipped: AgentChatFallbackSkip[]): string[] =>
    skipped.map((entry) => `Skipped step ${entry.stepIndex + 1}, ${entry.label}: ${entry.detail}.`);

  /**
   * The chain's move at a usage limit, once the limited turn has ended:
   * the next step that can run takes the same chat and continues the task.
   * With no step left, the chain's end applies (`wait`: today's auto-resume;
   * `stop`: the limit is shown and nothing is armed).
   *
   * `trigger: "chain_set"` is a chain saved on a chat already paused at a
   * limit: a step that runs takes it as above (its armed resume is cancelled
   * by the release), and when none can, the pause stays exactly as it was.
   *
   * `progress.switched` turns true once the chat runs on the step, so a
   * later failure does not arm a resume of the model it left.
   *
   * `failure` is a trigger other than a usage limit (`onTurnFailed`). It has
   * no published reset: the model it left counts as failed for
   * `FALLBACK_CHAIN_RETRY_MS`, a return is planned for then, and a `wait`
   * end tries the chat's model again then; a `stop` end lets the chat go
   * as a failed turn does with no chain.
   */
  const moveDown = async (
    managed: M,
    turnId: string | null,
    limitedModelKey: string | null,
    options: { trigger?: "limit" | "chain_set"; failure?: FallbackFailure | null } = {},
    progress: { switched: boolean } = { switched: false },
  ): Promise<void> => {
    const sessionId = managed.session.id;
    const onChainSet = options.trigger === "chain_set";
    const failure = options.failure ?? null;
    const reasonText = FALLBACK_TRIGGER_COPY[failure ?? "usage_limit"].reason;
    const compactOnly = compactOnlyTurns.has(turnId ?? deps.lastTurnIdBySession.get(sessionId) ?? "");
    // The persisted pending move stays until the move settles (the moved or
    // ended state below drops it), so a brain that stops mid-move runs it
    // again on load (`resumePersistedMove`).
    const settlePending = (): void => {
      if (!onChainSet) setPendingMove(managed, null);
    };
    // A person or an agent changed the model while the move waited: that
    // switch already released the limit, and removed the chain.
    if (limitedModelKey && limitedModelKey !== sessionModelKey(managed)) {
      settlePending();
      return;
    }
    const chain = managed.session.fallbackChain;
    // The chain went away, or the person turned this trigger off, while the
    // move waited: a limit waits as usual; another failure lets the chat go.
    if (!chain?.steps.length || !applies(managed) || (failure && !fallbackChainTriggers(chain).includes(failure))) {
      settlePending();
      if (failure) {
        if (!onChainSet) await releaseAfterFailure(managed);
        return;
      }
      if (!compactOnly && !onChainSet) deps.publishUsageLimitResumeArm(managed, turnId, deps.readUsageLimitAlternate(managed));
      return;
    }
    const nowMs = Date.now();
    const state = managed.session.fallbackChainState ?? emptyFallbackChainState();
    const limitedRun = sessionRun(managed);
    const limitedKey = fallbackRunKey(limitedRun.provider, limitedRun.instanceId);
    const fromModelKey = sessionModelKey(managed);
    // Read on the limited runtime, before the switch replaces it. A failure
    // that is not a limit publishes no reset.
    const resetAtMs = failure ? null : deps.usageLimitResetAtMs(managed);
    const resetKnown = resetAtMs != null && resetAtMs > nowMs;
    const limitedUntilMs = resetKnown ? resetAtMs : nowMs + FALLBACK_CHAIN_RETRY_MS;
    const limited = withLimitedRun(state.limited, {
      provider: limitedRun.provider,
      instanceId: limitedRun.instanceId,
      modelKey: fromModelKey,
      until: new Date(limitedUntilMs).toISOString(),
      resetKnown,
      ...(failure ? { failure } : {}),
    }, nowMs);
    const from = modelRefOf(managed);
    const leavingOrigin = state.stepIndex == null;
    const skipped: AgentChatFallbackSkip[] = [];
    const working: AgentChatFallbackChainState = { ...state, limited, pendingMove: null };
    // While the steps resolve, a person may change the model (which removes
    // the chain and releases the limit) or set a new chain: their choice wins.
    const chainStillOwnsMove = (): boolean => managed.session.fallbackChain === chain
      && sessionModelKey(managed) === fromModelKey;
    const superseded = (): Promise<void> | void => {
      logger.info("agent_chat.fallback_chain_move_superseded", { sessionId });
      // Same model, new or cleared chain (a save from the editor or the CLI
      // while this move ran; its own move start refused, this one is in
      // flight): the limit is still live, so start over on what is saved now.
      if (sessionModelKey(managed) === fromModelKey) {
        return moveDown(managed, turnId, limitedModelKey, options, progress);
      }
      settlePending();
    };
    // Steps only go down from where the chat is, so a backup refused with a
    // limit at once moves further down on that limit, never back up.
    for (let index = state.stepIndex == null ? 0 : state.stepIndex + 1; index < chain.steps.length; index += 1) {
      if (managed.closed || managed.deleted) return;
      const step = chain.steps[index]!;
      const resolved = await resolveStep(managed, step, index, limitedKey, fromModelKey, working, failure);
      if (!chainStillOwnsMove()) return superseded();
      if (!resolved.ok) {
        skipped.push(resolved.skip);
        continue;
      }
      const { target } = resolved;
      try {
        await applyTarget(managed, target, chain);
      } catch (error) {
        if (error instanceof FallbackChainMoveSupersededError || !chainStillOwnsMove()) return superseded();
        skipped.push({
          stepIndex: index,
          label: resolved.target.label,
          reason: "switch_refused",
          detail: getErrorMessage(error).replace(/^invalid_argument:\s*/, "").replace(/[.\s]+$/, ""),
        });
        continue;
      }
      progress.switched = true;
      failureRetryArmed.delete(sessionId);
      if (turnId) deps.rememberBoundedId(deps.usageLimitMovedTurnIds, turnId, 256);
      // A newer save (or a model change) overtook the move after the switch:
      // the chat stays where it landed, the new chain's state is not touched,
      // and the held queue runs here with no continue of the chain's own.
      if (managed.session.fallbackChain !== chain) {
        logger.info("agent_chat.fallback_chain_move_superseded", { sessionId, switched: true });
        settlePending();
        await releaseHoldWithoutContinue(managed);
        return;
      }
      // Smart balance must not move this chat back to the account it left
      // (only when the chain left that account; a model change on it keeps it).
      if (limitedRun.instanceId && isProviderInstanceProvider(limitedRun.provider)
        && fallbackRunKey(target.provider, target.instanceId) !== limitedKey) {
        const leftAtLimit = deps.usageLimitMovedFrom.get(sessionId) ?? new Set<string>();
        leftAtLimit.add(limitedRun.instanceId);
        deps.usageLimitMovedFrom.set(sessionId, leftAtLimit);
      }
      const returnAt = chain.returnWhenReset
        ? leavingOrigin ? new Date(limitedUntilMs).toISOString() : state.returnAt
        : null;
      setState(managed, {
        ...working,
        stepIndex: index,
        origin: leavingOrigin ? from : state.origin,
        returnAt,
        lastMove: { at: nowIso(), outcome: "moved", from: from.label, toStepIndex: index, to: target.label, skipped },
      });
      logger.info("agent_chat.fallback_chain_moved", {
        sessionId,
        fromProvider: from.provider,
        toProvider: target.provider,
        toModelId: target.modelId,
        step: index + 1,
        skipped: skipped.length,
      });
      deps.onFallbackChainOutcome?.({ action: "moved", outcome: "completed", provider: target.provider });
      emitChatEvent(managed, {
        type: "system_notice",
        noticeKind: "rate_limit",
        severity: "info",
        message: failure
          ? `${from.label} failed (${reasonText}). Continued on ${target.label}.`
          : `${usageLimitResumeProviderLabel(from.provider)} ran out. Continued on ${target.label}.`,
        detail: [
          failure
            ? `Fallback step ${index + 1} of ${chain.steps.length}. ${from.label} failed (${reasonText}), so ${BRAND.NAME} moved this chat to ${target.label} with the whole conversation.`
            : `Fallback step ${index + 1} of ${chain.steps.length}. ${from.label} hit its usage limit, so ${BRAND.NAME} moved this chat to ${target.label} with the whole conversation.`,
          ...skipLines(skipped),
          ...(returnAt
            ? [leavingOrigin && failure
              ? `It tries ${from.label} again in ${FALLBACK_CHAIN_RETRY_TEXT}.`
              : `It goes back to ${(leavingOrigin ? from : state.origin)?.label ?? "its own model"} after its limit resets.`]
            : []),
        ].join("\n"),
      });
      if (from.provider === "claude") deps.dismissClaudeSessionQuota(managed);
      // A queue the limit held runs on the new model in place of the continue.
      if (managed.usageLimitHeldSteers?.length) {
        await deps.releaseUsageLimitQueue(managed, { reason: "fallback_chain", continueText: null });
        return;
      }
      await deps.clearUsageLimitHold(managed, "fallback_chain");
      // A save while the hold cleared overtook the move: the chat stays where
      // it landed, and the newer chain did not ask for a continue.
      if (managed.session.fallbackChain !== chain) {
        logger.info("agent_chat.fallback_chain_move_superseded", { sessionId, switched: true });
        return;
      }
      // A compaction-only turn carries no task: on the same provider it runs
      // again; a new provider starts from the replayed transcript anyway.
      if (compactOnly && from.provider !== target.provider) return;
      try {
        await deps.sendMessage({
          sessionId,
          text: compactOnly
            ? "/compact"
            : failure
              ? `Continue where you stopped. The last turn failed on ${from.label} (${reasonText}), and this chat now runs on ${target.label}. Do not redo work that already completed.`
              : `Continue where you stopped. The last turn ended at ${from.label}'s usage limit, and this chat now runs on ${target.label}. Do not redo work that already completed.`,
        });
      } catch (error) {
        // The chat is on the new model; only the continuation did not start.
        // That is not a limit, so nothing is armed.
        if (isMovedAwayChatError(error)) return;
        logger.warn("agent_chat.fallback_chain_continue_failed", { sessionId, error: getErrorMessage(error) });
        emitChatEvent(managed, {
          type: "system_notice",
          noticeKind: "info",
          message: `This chat moved to ${target.label}, but the continuation did not start. Send a message to continue.`,
        });
      }
      return;
    }
    // A chain saved on a paused chat that no step can take changes nothing:
    // the pause, its armed resume and the chain's state stay as they were.
    if (onChainSet) {
      logger.info("agent_chat.fallback_chain_set_no_step", { sessionId, skipped: skipped.length });
      return;
    }
    // No step left: the chain's end. A second report of the same limit is
    // not a new limit (Claude reports one twice); Turn on still re-arms.
    if (turnId) deps.rememberBoundedId(fallbackChainEndedTurnIds, turnId, 256);
    const end = chain.end;
    // A failure again after the one retry ends as `stop` (below): recorded so.
    const outcome = failure && failureRetryArmed.has(sessionId) ? "stop" : end;
    setState(managed, {
      ...working,
      lastMove: { at: nowIso(), outcome, from: from.label, toStepIndex: null, to: null, skipped },
    });
    logger.info("agent_chat.fallback_chain_ended", { sessionId, end, skipped: skipped.length, ...(failure ? { failure } : {}) });
    if (failure) {
      // No limit to wait at: `stop` lets the chat go as a failed turn does
      // with no chain; `wait` tries this model again once, after
      // FALLBACK_CHAIN_RETRY_MS, through the same resume a limit arms (it
      // honours Don't continue too). A failure again before a turn completes
      // ends as `stop`.
      const retriedAlready = failureRetryArmed.has(sessionId);
      const stops = end === "stop" || retriedAlready;
      // A compaction-only turn arms no retry (below), so its notice promises none.
      const retries = !stops && !compactOnly && sessionAutoContinueAtUsageLimit(managed.session);
      emitChatEvent(managed, {
        type: "system_notice",
        noticeKind: "info",
        message: stops
          ? end === "wait"
            ? `${from.label} failed again (${reasonText}) and no fallback model is left. Send a message to try again.`
            : `${from.label} failed (${reasonText}) and no fallback model is left. Send a message to try again.`
          : retries
            ? `${from.label} failed (${reasonText}) and no fallback model is left. Trying it again in ${FALLBACK_CHAIN_RETRY_TEXT}.`
            : `${from.label} failed (${reasonText}) and no fallback model is left. Paused until you send a message.`,
        ...(skipped.length ? { detail: skipLines(skipped).join("\n") } : {}),
      });
      if (stops || compactOnly) {
        failureRetryArmed.delete(sessionId);
        await releaseAfterFailure(managed);
        return;
      }
      if (retries) failureRetryArmed.add(sessionId);
      deps.publishUsageLimitResumeArm(managed, turnId, null, { retryAtMs: nowMs + FALLBACK_CHAIN_RETRY_MS });
      return;
    }
    emitChatEvent(managed, {
      type: "system_notice",
      noticeKind: "rate_limit",
      severity: "info",
      message: end === "stop"
        ? `${from.label} ran out and no fallback model is left. Stopped at the limit.`
        : sessionAutoContinueAtUsageLimit(managed.session)
          ? `${from.label} ran out and no fallback model is left. Waiting for the limit to reset.`
          // Auto-continue is off, so nothing resumes at the reset (`publishUsageLimitResumeArm`).
          : `${from.label} ran out and no fallback model is left. Paused at the limit until you send a message.`,
      ...(skipped.length ? { detail: skipLines(skipped).join("\n") } : {}),
    });
    if (compactOnly) return;
    deps.publishUsageLimitResumeArm(managed, turnId, deps.readUsageLimitAlternate(managed), { stop: end === "stop" });
  };

  /**
   * On a fallback step past the reset of the model the chain left (or 30
   * minutes without one), the next turn starts on that model again: only
   * between turns, never while a limit or a move holds the chat. A model that
   * still fails falls down the chain again on its own.
   */
  const maybeReturn = async (managed: M): Promise<void> => {
    const chain = managed.session.fallbackChain;
    const state = managed.session.fallbackChainState;
    const origin = state?.origin;
    if (!chain?.returnWhenReset || !state || !origin || !state.returnAt) return;
    const returnAtMs = Date.parse(state.returnAt);
    if (Number.isFinite(returnAtMs) && returnAtMs > Date.now()) return;
    const sessionId = managed.session.id;
    if (managed.session.status === "active" || deps.runtimeMidTurn(managed) || deps.usageLimitHoldsQueue(managed)) return;
    if (
      fallbackReturnsInFlight.has(sessionId)
      || pendingUsageLimitMoves.has(sessionId)
      || usageLimitMoveInFlight.has(sessionId)
      || deps.accountSwitchesInFlight.has(sessionId)
    ) return;
    const retryLater = (reason: string): void => {
      logger.warn("agent_chat.fallback_chain_return_failed", { sessionId, error: reason });
      setState(managed, { ...state, returnAt: new Date(Date.now() + FALLBACK_CHAIN_RETRY_MS).toISOString() });
    };
    if (!origin.modelId) {
      retryLater("The model the chain left has no registry id.");
      return;
    }
    if (origin.instanceId && isProviderInstanceProvider(origin.provider) && !readInstance(origin.instanceId)?.signedIn) {
      retryLater("That account is signed out.");
      return;
    }
    const from = modelRefOf(managed);
    // The Custom provider or stored key it ran through comes back with it,
    // when this machine still has it; else it returns on the plain model.
    const usableRoute = (route: { presetId?: string | null; credentialId?: string | null }, field: string): boolean => {
      if (deps.launchRouteUsableHere(origin.provider, route)) return true;
      logger.warn("agent_chat.fallback_chain_return_route_dropped", { sessionId, field });
      return false;
    };
    const presetId = origin.presetId && usableRoute({ presetId: origin.presetId }, "presetId") ? origin.presetId : null;
    const credentialId = !presetId && origin.credentialId && usableRoute({ credentialId: origin.credentialId }, "credentialId")
      ? origin.credentialId
      : null;
    fallbackReturnsInFlight.add(sessionId);
    try {
      await applyTarget(managed, {
        provider: origin.provider,
        modelId: origin.modelId,
        reasoningEffort: origin.reasoningEffort,
        instanceId: origin.instanceId,
        presetId,
        credentialId,
        label: origin.label,
      }, chain);
    } catch (error) {
      // A newer chain (or a model change) took over: its state is its own.
      if (error instanceof FallbackChainMoveSupersededError || managed.session.fallbackChain !== chain) {
        logger.info("agent_chat.fallback_chain_return_superseded", { sessionId });
        return;
      }
      retryLater(getErrorMessage(error));
      return;
    } finally {
      fallbackReturnsInFlight.delete(sessionId);
    }
    if (managed.session.fallbackChain !== chain) {
      logger.info("agent_chat.fallback_chain_return_superseded", { sessionId, switched: true });
      return;
    }
    // Only the left model's own limit is over; another model this chat left
    // on that account keeps its record (Claude limits per model).
    const originKey = fallbackRunKey(origin.provider, origin.instanceId);
    const originModelKey = fallbackModelKey(origin.provider, origin.modelId, origin.model);
    const originFailure = state.limited.find((run) => fallbackRunKey(run.provider, run.instanceId) === originKey
      && run.modelKey === originModelKey)?.failure ?? null;
    setState(managed, {
      ...state,
      stepIndex: null,
      origin: null,
      returnAt: null,
      limited: state.limited.filter((run) => fallbackRunKey(run.provider, run.instanceId) !== originKey
        || (run.modelKey != null && run.modelKey !== originModelKey)),
      lastMove: { at: nowIso(), outcome: "returned", from: from.label, toStepIndex: null, to: origin.label, skipped: [] },
    });
    deps.usageLimitMovedFrom.get(sessionId)?.delete(origin.instanceId ?? "");
    failureRetryArmed.delete(sessionId);
    logger.info("agent_chat.fallback_chain_returned", { sessionId, provider: origin.provider, modelId: origin.modelId });
    emitChatEvent(managed, {
      type: "system_notice",
      noticeKind: "info",
      message: `Back on ${origin.label}.`,
      detail: originFailure
        ? `It failed (${FALLBACK_TRIGGER_COPY[originFailure].reason}) ${FALLBACK_CHAIN_RETRY_TEXT} ago, so ${BRAND.NAME} moved this chat back from ${from.label} to try it again.`
        : `Its usage limit has reset, so ${BRAND.NAME} moved this chat back from ${from.label}.`,
    });
  };

  /** A turn of this chat completed: a failure from here on gets its one retry again. */
  const noteTurnCompleted = (managed: M): void => {
    failureRetryArmed.delete(managed.session.id);
  };

  /** The chat closed, was deleted, or its armed retry was cancelled: its one retry is not spent. */
  const forgetFailureRetry = (sessionId: string): void => {
    failureRetryArmed.delete(sessionId);
  };

  /**
   * DAEX's own correction of where the chat stands on its chain (the CTO's
   * place from an older build, its main model changed while on a step). It
   * switches nothing and moves nothing.
   */
  const setPlace = (
    managed: M,
    place: Pick<AgentChatFallbackChainState, "stepIndex" | "origin" | "returnAt">,
  ): void => {
    setState(managed, { ...(managed.session.fallbackChainState ?? emptyFallbackChainState()), ...place });
  };

  /**
   * The step the chat runs on became its main model (the CTO's settings
   * picked it): the steps that are that model on that account leave the
   * chain (the check a save makes, `normalizeFallbackChainInput`'s own-model
   * rule), the others stay, and the chat is off any step. The model it
   * replaced is not added back.
   */
  const settleOnStepAsMain = (managed: M, main: { modelId: string; instanceId: string | null }): void => {
    const chain = managed.session.fallbackChain;
    const mainInstanceId = (provider: AgentChatProvider) => main.instanceId ?? deps.currentDefaultInstanceId(provider) ?? null;
    const isMain = (step: AgentChatFallbackStep): boolean => {
      if (step.modelId !== main.modelId) return false;
      if (!isProviderInstanceProvider(step.provider)) return true;
      if (step.account?.kind === "most_room") return false;
      const stepInstanceId = step.account?.kind === "account" ? step.account.instanceId : deps.currentDefaultInstanceId(step.provider) ?? null;
      return stepInstanceId == null || stepInstanceId === mainInstanceId(step.provider);
    };
    const steps = chain?.steps.filter((step) => !isMain(step)) ?? [];
    const chainChanged = Boolean(chain && steps.length !== chain.steps.length);
    if (chain && chainChanged) {
      if (steps.length) managed.session.fallbackChain = { ...chain, steps, updatedAt: nowIso() };
      else delete managed.session.fallbackChain;
    }
    setPlace(managed, { stepIndex: null, origin: null, returnAt: null });
    if (chainChanged) {
      emitTransientChatEnvelope(managed.session.id, {
        type: "session_meta_updated",
        fallbackChain: managed.session.fallbackChain ?? null,
      });
    }
  };

  /** A person's own account switch decides where the chat runs: a planned return is dropped. */
  const cancelReturn = (managed: M): void => {
    const state = managed.session.fallbackChainState;
    if (!state?.returnAt) return;
    setState(managed, { ...state, returnAt: null });
  };

  const view = (managed: M, notes: string[] = []): AgentChatFallbackChainView => {
    const unsupported = fallbackChainUnsupportedReason(managed.session);
    const allowedStepProviders = fallbackAllowedStepProviders(managed.session);
    const liveLimit = resolveUsageLimitResumeState(managed.usageLimitResume ?? null);
    const limitedNow = liveLimit && liveLimit.state !== "resuming" && liveLimit.provider === managed.session.provider
      ? { resetAt: liveLimit.resetAt ?? null }
      : null;
    return {
      sessionId: managed.session.id,
      provider: managed.session.provider,
      modelId: managed.session.modelId ?? null,
      fallbackChain: managed.session.fallbackChain ?? null,
      fallbackChainState: managed.session.fallbackChainState ?? null,
      supported: !unsupported,
      ...(unsupported ? { unsupportedReason: unsupported } : {}),
      ...(allowedStepProviders ? { allowedStepProviders } : {}),
      canFallFromCurrent: providerReportsUsageLimit(managed.session.provider),
      limitedNow,
      notes,
      supportedTriggers: [...FALLBACK_CHAIN_TRIGGERS],
      // The chat's own provider (or the one the chain moved it from) and every step's.
      detectableTriggers: detectableFallbackTriggers([
        managed.session.provider,
        managed.session.fallbackChainState?.origin?.provider,
        ...(managed.session.fallbackChain?.steps.map((step) => step.provider) ?? []),
      ]),
    };
  };

  /**
   * The chain as it travels in a cross-machine move. Account ids are per
   * machine, so a named account travels by its signed-in email (in
   * `accountLabel`); the destination maps it back (`arrivedChain`).
   */
  const portableChain = (chain: AgentChatFallbackChain): AgentChatFallbackChain => ({
    ...chain,
    steps: chain.steps.map((step) => {
      if (step.account?.kind !== "account") return step;
      const email = portableAccountEmail(step);
      const { accountLabel: _label, ...rest } = step;
      return email ? { ...rest, accountLabel: email } : rest;
    }),
  });

  /** A named account's email as it travels; a `missing:` account (it arrived here without a match) keeps the email it came with. */
  const portableAccountEmail = (step: AgentChatFallbackStep): string | null => {
    if (step.account?.kind !== "account") return null;
    const missing = missingFallbackAccountEmail(step.account);
    return deps.providerAccountEmail(step.provider, step.account.instanceId) ?? (missing?.includes("@") ? missing : null);
  };

  /**
   * The chat's chain as a caller would set it on another machine (a CTO home
   * move): a named account by its email (with none known, the step runs on
   * that machine's default account), most room as `auto`. No steps when the
   * chat has no chain.
   */
  const portableInput = (managed: M): AgentChatFallbackChainInput => {
    const chain = managed.session.fallbackChain;
    if (!chain?.steps.length) return { steps: [] };
    return {
      steps: chain.steps.map((step) => {
        const account = step.account?.kind === "most_room" ? "auto" : portableAccountEmail(step);
        return {
          modelId: step.modelId,
          ...(step.reasoningEffort ? { reasoningEffort: step.reasoningEffort } : {}),
          ...(account ? { account } : {}),
        };
      }),
      end: chain.end,
      returnWhenReset: chain.returnWhenReset,
      triggers: fallbackChainTriggers(chain),
    };
  };

  /**
   * Where the chat stands on its chain, when it is on a backup, as it travels
   * with a cross-machine move (`arrivedState` reads it back). Null on its own
   * model: the destination starts that state fresh.
   */
  const portablePlace = (managed: M): AgentChatPortableFallbackPlace | null => {
    const state = managed.session.fallbackChainState;
    if (state?.stepIndex == null || !state.origin) return null;
    const { instanceId, ...origin } = state.origin;
    return {
      stepIndex: state.stepIndex,
      origin: { ...origin, accountEmail: deps.providerAccountEmail(origin.provider, instanceId) },
      returnAt: state.returnAt,
    };
  };

  /** What a cross-machine move carries of the chain (the move keeps the chat's model), or null with no chain. */
  const portable = (managed: M): { fallbackChain: AgentChatFallbackChain; fallbackPlace?: AgentChatPortableFallbackPlace } | null => {
    const chain = managed.session.fallbackChain;
    if (!chain) return null;
    const place = portablePlace(managed);
    return { fallbackChain: portableChain(chain), ...(place ? { fallbackPlace: place } : {}) };
  };

  /**
   * A chain that arrived with a moved chat, checked again here. Steps whose
   * model this machine does not know stay (they skip at run time, with the
   * reason). A named account maps to the account signed in here with the
   * same email; with none, the rule stays named but points at nothing on
   * this machine, so the step skips rather than run on whichever login
   * happens to share the source's account id.
   */
  const arrivedChain = (raw: unknown): AgentChatFallbackChain | null => {
    const chain = parseFallbackChain(raw);
    if (!chain) return null;
    return {
      ...chain,
      updatedAt: nowIso(),
      steps: chain.steps.map((step) => {
        if (step.account?.kind !== "account") return step;
        const email = step.accountLabel?.includes("@") ? step.accountLabel : null;
        const local = email ? deps.localProviderAccountByEmail(step.provider, email) : null;
        const localLabel = local ? accountLabel(step.provider, local) : null;
        return {
          ...step,
          account: { kind: "account" as const, instanceId: local ?? missingFallbackAccountId(email) },
          ...(localLabel ? { accountLabel: localLabel } : {}),
        };
      }),
    };
  };

  /**
   * The state a moved chat starts with on its arrived chain: the step it was
   * on, the model it left (on the account here with the same email, else
   * that provider's default) and its planned return. Null when it was on its
   * own model.
   */
  const arrivedState = (raw: unknown, chain: AgentChatFallbackChain): AgentChatFallbackChainState | null => {
    const place = parsePortableFallbackPlace(raw, chain);
    if (!place) return null;
    const { accountEmail, presetId, credentialId, ...origin } = place.origin;
    const instanceId = accountEmail ? deps.localProviderAccountByEmail(origin.provider, accountEmail) : null;
    // A Custom provider or a stored key is this machine's own: kept only when it is here too.
    const keptPreset = presetId && deps.launchRouteUsableHere(origin.provider, { presetId }) ? presetId : null;
    const keptCredential = !keptPreset && credentialId && deps.launchRouteUsableHere(origin.provider, { credentialId })
      ? credentialId
      : null;
    return {
      ...emptyFallbackChainState(),
      stepIndex: place.stepIndex,
      origin: {
        ...origin,
        instanceId,
        ...(keptPreset ? { presetId: keptPreset } : {}),
        ...(keptCredential ? { credentialId: keptCredential } : {}),
      },
      returnAt: chain.returnWhenReset ? place.returnAt : null,
    };
  };

  const get = ({ sessionId }: AgentChatGetFallbackChainArgs): AgentChatFallbackChainView => {
    const normalizedSessionId = typeof sessionId === "string" ? sessionId.trim() : "";
    if (!normalizedSessionId) throw new AdeExpectedError("chat.getFallbackChain needs { sessionId }.", "user");
    return view(deps.ensureManagedSession(normalizedSessionId));
  };

  /**
   * A chain saved on a chat paused at a live limit, between turns and with no
   * move running, moves it now. When no step can take it the pause stays
   * exactly as it was (`moveDown`'s `chain_set` trigger).
   */
  const startMoveForLiveLimit = (managed: M): void => {
    const sessionId = managed.session.id;
    const live = resolveUsageLimitResumeState(managed.usageLimitResume ?? null);
    if (!live || live.state === "resuming" || live.provider !== managed.session.provider) return;
    if (!applies(managed) || managed.closed || managed.deleted) return;
    if (managed.session.status === "active" || deps.runtimeMidTurn(managed) || managed.turnAcceptedAt) return;
    if (
      pendingUsageLimitMoves.has(sessionId)
      || usageLimitMoveInFlight.has(sessionId)
      || deps.usageLimitHandoffInFlight.has(sessionId)
      || deps.accountSwitchesInFlight.has(sessionId)
      || fallbackReturnsInFlight.has(sessionId)
    ) return;
    if (deps.hasCrossMachineMoveLock(sessionId)) return;
    usageLimitMoveInFlight.add(sessionId);
    void moveDown(managed, live.turnId ?? null, null, { trigger: "chain_set" })
      .catch((error) => {
        logger.warn("agent_chat.fallback_chain_set_move_failed", { sessionId, error: getErrorMessage(error) });
      })
      .finally(() => {
        usageLimitMoveInFlight.delete(sessionId);
      });
  };

  /**
   * Sets (or, with `chain: null`, clears) a chat's fallback chain. Every step
   * is checked (`normalizeFallbackChainInput`). An agent may set a chain on
   * any chat it may change the model of, but no step may be a switch it
   * could not make itself (`updateSession`'s permission ceiling). Starting a
   * new chain forgets where an old one had moved the chat; the limits it saw
   * stay.
   */
  const set = (args: AgentChatSetFallbackChainArgs): AgentChatFallbackChainView => {
    const result = applyChain(args, {});
    // Only a carry-over can leave every step out; a caller's save throws first.
    if (!result) throw new AdeExpectedError("No step of this fallback chain could be kept.", "user");
    return result;
  };

  /**
   * A chain DAEX carries over by itself (the CTO's old backup list, the chain
   * a CTO home move brought), never a caller's save: a step that fails a
   * check is left out (`onInvalidStep`), a named account this machine does
   * not have is dropped from its step (`onAccountDropped`), and `top` names
   * the model the chain comes after when it is not the chat's own (the CTO's
   * main model while the thread is elsewhere). Null when no step could be
   * kept; the chat's chain is then left as it was.
   */
  const carryOver = (
    args: { sessionId: string; chain: AgentChatFallbackChainInput },
    options: {
      top?: { modelId: string; instanceId: string | null } | null;
      onInvalidStep: NonNullable<FallbackChainInputContext["onInvalidStep"]>;
      onAccountDropped?: FallbackChainInputContext["onAccountDropped"];
      /**
       * Forget the chat's place on its old chain (a home move: the moved-in
       * main model is the top, never the model this machine's chain left).
       */
      resetPlace?: boolean;
    },
  ): AgentChatFallbackChainView | null => applyChain(args, { ...options, carry: true });

  const applyChain = (
    { sessionId, chain, runtimeActor }: AgentChatSetFallbackChainArgs,
    options: {
      carry?: boolean;
      top?: { modelId: string; instanceId: string | null } | null;
      onInvalidStep?: FallbackChainInputContext["onInvalidStep"];
      onAccountDropped?: FallbackChainInputContext["onAccountDropped"];
      resetPlace?: boolean;
    },
  ): AgentChatFallbackChainView | null => {
    const normalizedSessionId = typeof sessionId === "string" ? sessionId.trim() : "";
    if (!normalizedSessionId) throw new AdeExpectedError("chat.setFallbackChain needs { sessionId, chain }.", "user");
    deps.assertChatRuntimeOwnedHere(normalizedSessionId, "set the fallback chain of");
    const managed = deps.ensureManagedSession(normalizedSessionId);
    const unsupported = fallbackChainUnsupportedReason(managed.session);
    const previousState = managed.session.fallbackChainState ?? null;
    // The one retry's marker goes only with a chain that was accepted: a
    // refused save must not grant another retry.
    if (chain === null || chain === undefined) {
      if (unsupported && !managed.session.fallbackChain) throw new AdeExpectedError(unsupported, "user");
      failureRetryArmed.delete(normalizedSessionId);
      delete managed.session.fallbackChain;
      // A carried-over chain no longer waits for its reconcile (a carry-over sets it again).
      managed.ctoChainAdoptedAwaitingReconcile = false;
      setState(managed, fallbackStateForNewChain(previousState));
      emitTransientChatEnvelope(normalizedSessionId, { type: "session_meta_updated", fallbackChain: null });
      deps.onFallbackChainOutcome?.({ action: "set", outcome: "disabled", provider: managed.session.provider });
      return view(managed);
    }
    if (unsupported) throw new AdeExpectedError(unsupported, "user");
    const currentRun = sessionRun(managed);
    // The chain's top: the chat's own model, or the model a chain already
    // moved it away from while it runs on a step (that step may stay listed).
    const onStepNow = previousState?.stepIndex != null && previousState.origin ? previousState.origin : null;
    const top = options.top ?? (onStepNow
      ? { modelId: onStepNow.modelId, instanceId: onStepNow.instanceId }
      : { modelId: managed.session.modelId ?? null, instanceId: currentRun.instanceId });
    const normalized = normalizeFallbackChainInput(chain, {
      provider: managed.session.provider,
      topModelId: top.modelId,
      topInstanceId: top.instanceId,
      defaultInstanceId: (provider) => deps.currentDefaultInstanceId(provider) ?? null,
      validateEffort: (provider, effort, descriptor) => deps.validateReasoningEffort({ provider, effort, descriptor }),
      resolveAccount: (provider, value) => {
        const id = deps.requestedAccountId(provider, value);
        const instance = id ? readInstance(id) : null;
        return instance && instance.provider === provider
          ? { instanceId: instance.id, label: providerAccountDisplayName(instance) }
          : null;
      },
      refuseStepProvider: (provider) => fallbackStepProviderRefusal(managed.session, provider),
      ...(options.carry
        ? {
          ...(options.onInvalidStep ? { onInvalidStep: options.onInvalidStep } : {}),
          onUnknownAccount: "default" as const,
          ...(options.onAccountDropped ? { onAccountDropped: options.onAccountDropped } : {}),
        }
        : {}),
      ...(runtimeActor?.kind === "agent"
        ? { assertStepAllowed: (modelId: string) => deps.assertAgentModelSwitchCeiling(managed, runtimeActor, modelId) }
        : {}),
    });
    // Only a carry-over that left every step out gets here.
    if (!normalized.steps.length) return null;
    // No triggers sent keeps the chain's own (an older client's save must
    // not turn off what another one turned on).
    const triggers = normalized.triggers ?? fallbackChainTriggers(managed.session.fallbackChain);
    const next: AgentChatFallbackChain = {
      steps: normalized.steps,
      end: normalized.end,
      returnWhenReset: normalized.returnWhenReset,
      ...(triggers.length > 1 ? { triggers } : {}),
      updatedAt: nowIso(),
    };
    const nextState = options.resetPlace
      ? fallbackStateForNewChain(previousState)
      : fallbackStateForEditedChain(managed.session.fallbackChain ?? null, next, previousState);
    failureRetryArmed.delete(normalizedSessionId);
    managed.session.fallbackChain = next;
    managed.ctoChainAdoptedAwaitingReconcile = false;
    setState(managed, nextState);
    emitTransientChatEnvelope(normalizedSessionId, { type: "session_meta_updated", fallbackChain: next });
    logger.info("agent_chat.fallback_chain_set", {
      sessionId: normalizedSessionId,
      steps: next.steps.length,
      end: next.end,
      triggers: fallbackChainTriggers(next).join(","),
    });
    deps.onFallbackChainOutcome?.({ action: "set", outcome: "enabled", provider: managed.session.provider });
    // A chat already paused at a limit does not wait for the next one.
    startMoveForLiveLimit(managed);
    return view(managed, normalized.notes);
  };

  return {
    applies,
    unsupportedReason: (managed: M): string | null => fallbackChainUnsupportedReason(managed.session),
    endAnsweredTurn,
    onTurnFailed,
    noteTurnCompleted,
    forgetFailureRetry,
    pendingMoveOwnsRestart,
    setPendingMove,
    queueMove,
    dropPendingMove,
    resumePersistedMove,
    runMove,
    moveDown,
    maybeReturn,
    cancelReturn,
    setPlace,
    settleOnStepAsMain,
    portable,
    portableInput,
    arrivedChain,
    arrivedState,
    get,
    set,
    carryOver,
  };
}
