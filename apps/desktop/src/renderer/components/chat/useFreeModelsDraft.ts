import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from "react";
import { isFreeModel, pickFreeDefaultModelId } from "../../../shared/freeModels";
import type { AiSettingsStatus, OpenProjectBinding } from "../../../shared/types";
import { AI_STATUS_CACHE_UPDATED_EVENT } from "../../lib/aiDiscoveryCache";
import { subscribeToolInstalled } from "../../lib/toolsCacheEvents";
import { resolveModelDescriptorWithRuntimeCatalog } from "../shared/ModelPicker/modelCatalog";
import { fetchSharedRuntimeCatalog } from "../shared/ModelPicker/sharedCatalogFetch";

function isFreeInScope(modelId: string, scopeKey: string): boolean {
  return isFreeModel(resolveModelDescriptorWithRuntimeCatalog(modelId, scopeKey) ?? { id: modelId });
}

/** The least time between two loads of the free models for one machine. */
const FREE_CATALOG_RETRY_MS = 30_000;

/** False when the composer refuses the model. */
type ModelChangeRef = MutableRefObject<((modelId: string) => boolean) | null>;

/**
 * Free models (`shared/freeModels.ts`) in a chat pane's draft, from the
 * composer machine's AI status:
 *
 * - with nothing signed in there, a fresh draft starts on a free model;
 * - OpenCode's catalog loads without a picker, so that model is known;
 * - a new person's sign-in strip offers "Use a free model";
 * - a sign-in on the machine puts the draft back on the model it opened on,
 *   once that model can run.
 *
 * A fresh draft bound for DAEX Cloud (`cloudDraft`) asks the account
 * instead of a machine: the account's sign-ins for DAEX Cloud decide
 * "nothing signed in", and the account state and DAEX Cloud's model list
 * decide the free model (`cloudChatFreeDefaultModelId`). No machine is read
 * or woken for it, and no strip is offered there.
 *
 * The free default is ADE's pick: it is not remembered as the machine's
 * launch default or as "last used", and any model someone chose wins.
 */
export function useFreeModelsDraft(args: {
  aiStatus: AiSettingsStatus | null;
  /** The composer's model list: the models that can run now. */
  availableModelIds: readonly string[];
  /** The composer machine's runtime catalog key. */
  catalogScopeKey: string;
  /** The composer machine's binding; the catalog load goes there. */
  runtimeBinding: OpenProjectBinding | null;
  /** The composer machine is not this tab's: no local tools push then. */
  composerIsRemote: boolean;
  /** The chat or draft the composer shows (the pane's companion state key). */
  draftKey: string;
  /**
   * A fresh chat draft the person runs here with the composer's own model:
   * not a subagent, a cloud or CLI draft, a parallel set or a narrowed list.
   */
  freshDraft: boolean;
  /**
   * A fresh chat draft bound for DAEX Cloud (the same exclusions as
   * `freshDraft`, which is false for it), with the account's answers: null
   * for every other draft. `nothingSignedIn` null: not known yet.
   */
  cloudDraft?: { nothingSignedIn: boolean | null; freeDefaultModelId: string | null } | null;
  modelId: string;
  /** The composer's model and preferences have loaded. */
  composerReady: boolean;
  /** A person's model choice: sets `draftModelChosenRef`. */
  personModelChangeRef: ModelChangeRef;
  /** The same change for ADE's own pick: not a choice. */
  adeModelChangeRef: ModelChangeRef;
  /** Set to keep ADE's pick out of the launch defaults and "last used". */
  draftKeepsMachineDefaultsRef: MutableRefObject<boolean>;
  /** True once a person, a caller or a restored draft chose the model. The pane resets it per draft. */
  draftModelChosenRef: MutableRefObject<boolean>;
  refreshAvailableModels: (options?: { revalidate?: boolean }) => Promise<unknown>;
}): { offerFreeModel: boolean; handleUseFreeModel: () => void } {
  const {
    aiStatus,
    availableModelIds,
    catalogScopeKey,
    runtimeBinding,
    composerIsRemote,
    draftKey,
    freshDraft,
    cloudDraft = null,
    modelId,
    composerReady,
    personModelChangeRef,
    adeModelChangeRef,
    draftKeepsMachineDefaultsRef,
    draftModelChosenRef,
    refreshAvailableModels,
  } = args;
  // A DAEX Cloud draft reads no machine status: the account answers (`cloudDraft`).
  const status = cloudDraft ? null : aiStatus?.freeModels ?? null;
  const nothingSignedIn = cloudDraft ? cloudDraft.nothingSignedIn === true : status?.nothingSignedIn === true;
  // The default and its undo run for a fresh local draft and a fresh DAEX Cloud draft alike.
  const defaultDraft = freshDraft || cloudDraft != null;
  const opencodeInstalled = aiStatus?.opencodeBinaryInstalled === true;
  const freeModelIds = useMemo(
    () => availableModelIds.filter((id) => isFreeInScope(id, catalogScopeKey)),
    [availableModelIds, catalogScopeKey],
  );
  const localFreeDefaultModelId = useMemo(
    () => (status ? pickFreeDefaultModelId(freeModelIds, status.preferredDefaultModelIds) : null),
    [freeModelIds, status],
  );
  const freeDefaultModelId = cloudDraft ? cloudDraft.freeDefaultModelId : localFreeDefaultModelId;
  const latestRef = useRef({ runtimeBinding });
  latestRef.current = { runtimeBinding };
  const runtimeBindingKey = runtimeBinding?.key ?? null;

  // Free models come from OpenCode's catalog, which loads when a picker opens
  // it. With nothing signed in, load it for the composer's machine, so a new
  // chat can start on a free model before anyone opens the picker.
  // One load per scope and status read: a load that failed, or listed no free
  // model, runs again on a later status re-read. A re-read that says the same
  // keeps the old status object, so the reads are counted from the cache
  // event, and only while no free model is known. A retry waits 30 s after
  // the last load and skips the freshness check, or it would answer with the
  // same empty list.
  const waitingForFreeModels = freshDraft && nothingSignedIn && opencodeInstalled && freeModelIds.length === 0;
  const [statusReads, setStatusReads] = useState(0);
  useEffect(() => {
    if (!waitingForFreeModels) return undefined;
    const onUpdated = () => setStatusReads((count) => count + 1);
    window.addEventListener(AI_STATUS_CACHE_UPDATED_EVENT, onUpdated);
    return () => window.removeEventListener(AI_STATUS_CACHE_UPDATED_EVENT, onUpdated);
  }, [waitingForFreeModels]);
  const catalogRequestedForRef = useRef<{
    scopeKey: string;
    status: AiSettingsStatus | null;
    statusReads: number;
    at: number;
  } | null>(null);
  useEffect(() => {
    if (!waitingForFreeModels) return;
    const previous = catalogRequestedForRef.current;
    const retry = previous != null && previous.scopeKey === catalogScopeKey;
    if (retry) {
      // Nothing new was read, or the last load is too recent.
      if (previous.status === aiStatus && previous.statusReads === statusReads) return;
      if (Date.now() - previous.at < FREE_CATALOG_RETRY_MS) return;
    }
    catalogRequestedForRef.current = { scopeKey: catalogScopeKey, status: aiStatus, statusReads, at: Date.now() };
    void fetchSharedRuntimeCatalog({
      scopeKey: catalogScopeKey,
      mode: retry ? "force" : "refresh-stale",
      refreshProvider: "opencode",
      pin: latestRef.current.runtimeBinding,
    });
    // The shared catalog store moves this scope's version when the read
    // lands, so the pane's model memos re-derive without a callback.
  }, [aiStatus, catalogScopeKey, runtimeBindingKey, statusReads, waitingForFreeModels]);

  // OpenCode is still downloading on this computer (it downloads at launch
  // when no agent is set up): re-read the status when it lands, and the
  // effect above then loads the free models.
  useEffect(() => {
    if (!freshDraft || !nothingSignedIn || opencodeInstalled || composerIsRemote) return undefined;
    return subscribeToolInstalled("opencode", () => {
      void refreshAvailableModels({ revalidate: true });
    });
  }, [composerIsRemote, freshDraft, nothingSignedIn, opencodeInstalled, refreshAvailableModels]);

  /** The draft's opening model, and the free model ADE put in its place. */
  const freeDefaultRef = useRef<{ baseModelId: string | null; settled: boolean; appliedId: string | null }>({
    baseModelId: null,
    settled: false,
    appliedId: null,
  });
  useEffect(() => {
    // Another chat or draft: the next draft decides again. The pane resets
    // `draftModelChosenRef` itself, before the effects that set it.
    freeDefaultRef.current = { baseModelId: null, settled: false, appliedId: null };
  }, [draftKey]);
  useEffect(() => {
    const state = freeDefaultRef.current;
    if (state.settled || !defaultDraft || !composerReady || !nothingSignedIn) return;
    if (state.baseModelId === null) state.baseModelId = modelId;
    // A model someone chose wins, also one chosen before the status arrived,
    // and so does a model that is already free.
    if (draftModelChosenRef.current || modelId !== state.baseModelId || isFreeInScope(modelId, catalogScopeKey)) {
      state.settled = true;
      return;
    }
    if (!freeDefaultModelId || !adeModelChangeRef.current) return;
    // A refused change leaves the draft to decide again on its next inputs.
    if (!adeModelChangeRef.current(freeDefaultModelId)) return;
    state.settled = true;
    state.appliedId = freeDefaultModelId;
    // After the change, which clears the flag as a person's pick would.
    draftKeepsMachineDefaultsRef.current = true;
    // `draftKey`: another draft on the same model decides again.
  }, [adeModelChangeRef, catalogScopeKey, composerReady, defaultDraft, draftKey, draftKeepsMachineDefaultsRef, draftModelChosenRef, freeDefaultModelId, modelId, nothingSignedIn]);

  // Someone signed in on the machine (or, for a DAEX Cloud draft, on the
  // account) while the draft sat on ADE's free model: put back the model the
  // draft opened on, once that model can run (a Codex sign-in does not make a
  // Claude draft work). A status not read yet (null) is not a sign-in.
  const signedInNow = cloudDraft ? cloudDraft.nothingSignedIn === false : status != null && !status.nothingSignedIn;
  useEffect(() => {
    const state = freeDefaultRef.current;
    if (!signedInNow || !defaultDraft || !state.appliedId || !state.baseModelId) return;
    if (draftModelChosenRef.current || modelId !== state.appliedId) {
      state.appliedId = null;
      return;
    }
    if (!availableModelIds.includes(state.baseModelId)) return;
    if (adeModelChangeRef.current?.(state.baseModelId)) state.appliedId = null;
  }, [adeModelChangeRef, availableModelIds, defaultDraft, draftModelChosenRef, modelId, signedInNow]);

  const handleUseFreeModel = useCallback(() => {
    if (freeDefaultModelId) personModelChangeRef.current?.(freeDefaultModelId);
  }, [freeDefaultModelId, personModelChangeRef]);

  // The strip offers a free model only to a brand-new person: nothing signed
  // in now, and nothing ever signed in on this machine. An open chat can
  // change to it too (a chat takes any model).
  const offerFreeModel = nothingSignedIn
    && status?.everSignedIn === false
    && freeDefaultModelId != null;

  return { offerFreeModel, handleUseFreeModel };
}
