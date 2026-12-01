import type { Logger } from "../logging/logger";
import { getErrorMessage } from "../shared/utils";
import { resolvePatchModelId, type CtoStateService } from "../cto/ctoStateService";
import {
  FALLBACK_CHAIN_RETRY_MS,
  fallbackModelLabel,
  type AgentChatFallbackModelRef,
} from "../../../shared/chatFallbackChain";
import { getModelById, resolveModelAlias, resolveProviderGroupForModel } from "../../../shared/modelRegistry";
import { isProviderInstanceProvider } from "../../../shared/types/providerInstances";
import type { ChatFallbackChainSession, createChatFallbackChain } from "./chatFallbackChainEngine";

/** Where an older build left the CTO on its backup list (`PersistedChatState.ctoFallback`). */
export type LegacyCtoFallbackPlace = { index: number; since: number | null; retryAt: number | null };

/** The parts of a chat-service session the CTO's chain carry-over reads and writes. */
export type CtoFallbackChainAdoptSession = ChatFallbackChainSession & {
  /** See ManagedChatSession.legacyCtoFallback. */
  legacyCtoFallback?: LegacyCtoFallbackPlace | null;
};

export type CtoFallbackChainAdoptDeps<M extends CtoFallbackChainAdoptSession> = {
  logger: Logger;
  ctoState: Pick<CtoStateService, "readPendingFallbackChain" | "clearPendingFallbackChain" | "getIdentity"> | null;
  chains: Pick<ReturnType<typeof createChatFallbackChain<M>>, "carryOver" | "set" | "setPlace" | "settleOnStepAsMain">;
  persistChatState: (managed: M) => boolean;
  currentDefaultInstanceId: (provider: string) => string | undefined;
};

/**
 * The CTO chat's fallback chain as DAEX carries it over by itself: the
 * backup list of a build from before the CTO used the chain, the chain a
 * home move brought, and the chain's place when the CTO's main model changes
 * under it. The chain itself is the chat's, as on any chat
 * (`chatFallbackChainEngine.ts`).
 */
export function createCtoFallbackChainAdopt<M extends CtoFallbackChainAdoptSession>(deps: CtoFallbackChainAdoptDeps<M>) {
  const { logger, ctoState, chains, persistChatState } = deps;

  /** The CTO's main model (its identity's pick) as the chain names a model, or null with none this build knows. */
  const readMainModel = (): AgentChatFallbackModelRef | null => {
    const prefs = ctoState?.getIdentity().modelPreferences ?? null;
    // An older identity may hold only the provider and model.
    const ref = prefs ? prefs.modelId || resolvePatchModelId(prefs.provider, prefs.model) : null;
    const descriptor = ref ? getModelById(ref) ?? resolveModelAlias(ref) : undefined;
    if (!prefs || !descriptor) return null;
    const provider = resolveProviderGroupForModel(descriptor);
    return {
      provider,
      modelId: descriptor.id,
      model: prefs.model,
      reasoningEffort: prefs.reasoningEffort ?? null,
      instanceId: isProviderInstanceProvider(provider)
        ? prefs.instanceId?.trim() || deps.currentDefaultInstanceId(provider) || null
        : null,
      label: fallbackModelLabel(provider, descriptor.id, prefs.model),
    };
  };

  /**
   * An older build left the CTO on one of its backups: the chain takes over
   * from that step, with the main model as the one it left and the return
   * that build planned (its reset, else 30 minutes after the move). Only when
   * the thread really runs that step's model, and not on the main model and
   * account themselves.
   */
  const placeOnLegacyBackup = (
    managed: M,
    legacy: LegacyCtoFallbackPlace,
    stepIndex: number,
    main: AgentChatFallbackModelRef,
  ): boolean => {
    const step = managed.session.fallbackChain?.steps[stepIndex];
    if (!step || step.modelId !== managed.session.modelId) return false;
    const provider = managed.session.provider;
    const sessionInstance = isProviderInstanceProvider(provider)
      ? managed.session.instanceId?.trim() || deps.currentDefaultInstanceId(provider) || null
      : null;
    if (managed.session.modelId === main.modelId && sessionInstance === main.instanceId) return false;
    const returnAtMs = legacy.retryAt ?? (legacy.since ?? Date.now()) + FALLBACK_CHAIN_RETRY_MS;
    chains.setPlace(managed, { stepIndex, origin: main, returnAt: new Date(returnAtMs).toISOString() });
    return true;
  };

  /**
   * The CTO chat takes a chain waiting for it (`ctoStateService.
   * readPendingFallbackChain`). It replaces the chat's chain once, as the
   * chain after the CTO's main model, then leaves the sidecar, so a second
   * load does nothing. A step this machine cannot run as the CTO (unknown
   * model, a provider the CTO cannot run on, a repeat) is left out with a log
   * line; a named account this machine does not have is dropped from its
   * step, which then runs on the default account. An older build's "on a
   * backup now" (`legacyCtoFallback`) becomes the chain's place, with its
   * return planned. A chat owned elsewhere, or a save that failed, keeps it
   * waiting for the next try. Returns whether a chain was taken.
   */
  const adoptCtoFallbackChain = (managed: M): boolean => {
    if (!ctoState || managed.session.identityKey !== "cto" || managed.closed || managed.deleted) return false;
    const sessionId = managed.session.id;
    let pending: ReturnType<CtoStateService["readPendingFallbackChain"]>;
    try {
      pending = ctoState.readPendingFallbackChain();
    } catch (error) {
      logger.warn("agent_chat.cto_fallback_chain_read_failed", { sessionId, error: getErrorMessage(error) });
      return false;
    }
    if (!pending) {
      if (managed.legacyCtoFallback) {
        // On a backup of a list that is gone: nothing to place it on.
        managed.legacyCtoFallback = null;
        persistChatState(managed);
      }
      return false;
    }
    const { source, chain } = pending;
    for (const entry of pending.dropped) {
      logger.warn("agent_chat.cto_fallback_step_dropped", { sessionId, source, model: entry.model, reason: "No model this build knows." });
    }
    const main = readMainModel();
    // Indexes into `chain.steps` the chain's own checks left out.
    const leftOut = new Set<number>();
    let adopted = false;
    try {
      if (!chain.steps.length) {
        // A home move with no chain clears this one; an old backup list none
        // of whose entries resolve leaves it, as when the checks drop them all.
        if (source === "home_move" && managed.session.fallbackChain) chains.set({ sessionId, chain: null });
      } else {
        adopted = chains.carryOver({ sessionId, chain }, {
          top: main ? { modelId: main.modelId!, instanceId: main.instanceId } : null,
          // A home move brings its own main model: the place this machine's
          // chain had (and its return to the model it left) does not carry.
          resetPlace: source === "home_move",
          onInvalidStep: (index, message) => {
            leftOut.add(index);
            logger.warn("agent_chat.cto_fallback_step_dropped", { sessionId, source, step: index + 1, reason: message });
          },
          onAccountDropped: (index) => {
            logger.warn("agent_chat.cto_fallback_account_dropped", { sessionId, source, step: index + 1 });
          },
        }) != null;
        // Every step was left out. A home move brought the old home's chain,
        // so the chat's own (older) chain goes as an empty one would; an old
        // backup list leaves the chat's chain as it was.
        if (!adopted && source === "home_move" && managed.session.fallbackChain) chains.set({ sessionId, chain: null });
      }
    } catch (error) {
      logger.warn("agent_chat.cto_fallback_chain_adopt_failed", { sessionId, source, error: getErrorMessage(error) });
      return false;
    }
    const legacy = source === "backup_list" ? managed.legacyCtoFallback ?? null : null;
    let placed = false;
    if (legacy && adopted && main && !pending.dropped.some((entry) => entry.index === legacy.index)) {
      // The old list's index, past the entries no model names, then past the steps the checks left out.
      const inputIndex = legacy.index - pending.dropped.filter((entry) => entry.index < legacy.index).length;
      if (inputIndex < chain.steps.length && !leftOut.has(inputIndex)) {
        const stepIndex = inputIndex - [...leftOut].filter((index) => index < inputIndex).length;
        placed = placeOnLegacyBackup(managed, legacy, stepIndex, main);
      }
    }
    managed.legacyCtoFallback = null;
    if (adopted) managed.ctoChainAdoptedAwaitingReconcile = true;
    // The sidecar is the only other copy: it stays until this one is on disk.
    if (!persistChatState(managed)) return adopted;
    try {
      ctoState.clearPendingFallbackChain();
    } catch (error) {
      logger.warn("agent_chat.cto_fallback_chain_clear_failed", { sessionId, error: getErrorMessage(error) });
    }
    logger.info("agent_chat.cto_fallback_chain_adopted", {
      sessionId,
      source,
      steps: managed.session.fallbackChain?.steps.length ?? 0,
      dropped: leftOut.size + pending.dropped.length,
      placed,
    });
    return adopted;
  };

  /**
   * The CTO's main model changed while its chain has the thread on a step:
   * - the new main model is the step it is on: it stays there as its main
   *   model, that step leaves the chain (a chain never lists its own model),
   *   and the chain starts from the top again (no return to the model it
   *   replaced, which is not added back);
   * - the same main model at another thinking level: the return lands on that
   *   level. With no level stored, the return keeps its own.
   * - another model became the main without moving the thread (an
   *   identity-only change): the return lands on that new main model.
   * A main change made through a model switch moved the thread itself, which
   * removed the chain.
   */
  const syncCtoChainPlaceWithMain = (managed: M): void => {
    const state = managed.session.fallbackChainState;
    if (managed.session.identityKey !== "cto" || state?.stepIndex == null || !state.origin) return;
    const main = readMainModel();
    if (!main?.modelId) return;
    // A backup on another account of the main model itself is still a backup,
    // unless the main moved to the account that backup runs on.
    const provider = managed.session.provider;
    const sessionInstance = isProviderInstanceProvider(provider)
      ? managed.session.instanceId?.trim() || deps.currentDefaultInstanceId(provider) || null
      : null;
    const mainAccountTakesStep = sessionInstance === main.instanceId && (state.origin.instanceId ?? null) !== main.instanceId;
    // The step the thread runs on is the main only on the main's account too.
    const stepIsMain = main.modelId === managed.session.modelId
      && (!isProviderInstanceProvider(provider) || sessionInstance === main.instanceId);
    if (stepIsMain && (main.modelId !== state.origin.modelId || mainAccountTakesStep)) {
      chains.settleOnStepAsMain(managed, { modelId: main.modelId, instanceId: main.instanceId });
      logger.info("agent_chat.cto_fallback_step_became_main", { sessionId: managed.session.id, modelId: main.modelId });
      return;
    }
    // Another model, or the same model on another account, became the main
    // (an identity-only change, such as `cto.updateIdentity`): the thread
    // stays on its step, and the return lands on the new main, never on the
    // one it replaced. A new model brings its own thinking level (its default
    // when none is stored); an account-only change keeps the return's level.
    const modelChanged = main.modelId !== state.origin.modelId;
    if (modelChanged || (main.instanceId ?? null) !== (state.origin.instanceId ?? null)) {
      chains.setPlace(managed, {
        stepIndex: state.stepIndex,
        origin: {
          ...main,
          reasoningEffort: modelChanged
            ? main.reasoningEffort ?? null
            : main.reasoningEffort ?? state.origin.reasoningEffort ?? null,
        },
        returnAt: state.returnAt,
      });
      logger.info("agent_chat.cto_fallback_return_retargeted", { sessionId: managed.session.id, modelId: main.modelId });
      return;
    }
    if (
      main.reasoningEffort != null
      && main.reasoningEffort !== (state.origin.reasoningEffort ?? null)
    ) {
      chains.setPlace(managed, {
        stepIndex: state.stepIndex,
        origin: { ...state.origin, reasoningEffort: main.reasoningEffort },
        returnAt: state.returnAt,
      });
    }
  };

  return { adoptCtoFallbackChain, syncCtoChainPlaceWithMain };
}
