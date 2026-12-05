import { forwardRef, memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import { CaretDown, Lightning } from "@phosphor-icons/react";
import {
  modelSupportsFastMode,
  modelSupportsUltrafast,
  type FastTier,
  modelSupportsServiceTier,
  type AuthType,
  type ModelDescriptor,
  type ProviderFamily,
} from "../../../../shared/modelRegistry";
import { ModelRowLogo } from "../ProviderLogos";
import { HarnessLogo } from "../HarnessLogo";
import type { HarnessPresetLogo } from "../../../../shared/harnessPresets";
import { cn } from "../../ui/cn";
import { usePortalContainer } from "../../ui/portalContainer";
import { Z_LAYERS } from "../../ui/zLayers";
import { ModelPickerContent, type ModelPickerSelection } from "./ModelPickerContent";
import type { UnsupportedProviderNotice } from "./ModelPickerEmptyState";
import type { AuthStatus } from "./ModelPickerRail";
import {
  createUnknownModelPlaceholder,
  descriptorsFromAgentChatModelCatalog,
  filterFallbackModelsToRuntimeCatalog,
  mergeSelectorModels,
  requestModelCatalog,
  resolveModelDescriptorWithRuntimeCatalog,
} from "./modelCatalog";
import { useModelRecents } from "./useModelRecents";
import type {
  AgentChatModelCatalog,
  AgentChatModelCatalogRefreshProvider,
  OpenProjectBinding,
} from "../../../../shared/types";
import type { CursorCloudServiceTier } from "../../../../shared/types/config";
import {
  getSharedRuntimeCatalog,
  runtimeCatalogProviderIsFresh,
  refreshProviderForFamily,
  DEFAULT_RUNTIME_CATALOG_SCOPE,
  isPersonalChatCatalogScopeKey,
} from "./runtimeCatalogCache";
import { fetchSharedRuntimeCatalog } from "./sharedCatalogFetch";
import { useRuntimeCatalogVersion } from "./useRuntimeCatalogVersion";
import {
  ADE_FREE_MODELS_REPORTING_CHAT_MESSAGE,
  ADE_FREE_MODELS_REPORTING_ROW_LINE,
  ADE_FREE_OPENCODE_PROVIDER_ID,
  isAdeFreeModelId,
} from "../../../../shared/adeFreeModels";
import { showToast } from "../../app/toast/toastStore";
import type { AdeFreeRowLock } from "./ModelPickerContent";
import { useCloudAccount } from "../../../state/cloudAccountStore";
import { askAdeFreeModelsConsent } from "./AdeFreeModelsConsentDialog";
import { askAdeFreeModelsUnlock } from "./AdeFreeModelsUnlockDialog";
import { revalidateProviderAuthStatus } from "./useProviderAuthStatus";
import { selectActiveProjectRoot, useAppStore } from "../../../state/appStore";

/** The saved preset (or ad-hoc route) a surface is running on, for the trigger. */
export type ModelPickerActivePreset = {
  name: string;
  logo: HarnessPresetLogo;
  /**
   * The preset's accent, drawn as the mark's ring.
   *
   * Present for a route too, where it is the harness's own colour. Omitted only
   * by callers that have no accent to give — and then the ring is absent, not
   * the default purple, because a wrong brand is worse than no ring.
   */
  accentColor?: string | null;
};

export type ModelPickerProps = {
  value: string;
  /**
   * The trigger's label while `value` is empty. "Select model" (the default)
   * asks for a pick, which only a new draft needs; an existing chat whose model
   * has not been read yet passes a loading label instead.
   */
  emptyLabel?: string;
  /**
   * The preset this chat launched from. When set, the trigger shows the
   * preset's logo and name instead of the model's — the preset is what the user
   * chose, and it names the model, the effort and the permission mode at once.
   * The model id stays reachable as the trigger's tooltip.
   */
  activePreset?: ModelPickerActivePreset | null;
  /**
   * `options.presetId` arrives only from the Custom tab. A caller that has
   * no preset plumbing yet can ignore it — the model id alone still describes
   * a launchable selection.
   */
  onChange: (modelId: string, options?: ModelPickerSelection) => void;
  compact?: boolean;
  disabled?: boolean;
  availableModelIds?: string[];
  catalogMode?: "all" | "available-only";
  filter?: (model: ModelDescriptor) => boolean;
  /** Explains why a provider family is excluded by this picker (e.g. scout eligibility). */
  unsupportedProviderReason?: (family: ProviderFamily) => UnsupportedProviderNotice | null;
  models?: readonly ModelDescriptor[];
  providerAuthStatus?: Partial<Record<ProviderFamily, AuthStatus>>;
  /**
   * Families whose runtime is not installed, from the same status as
   * `providerAuthStatus` (`familiesWithoutRuntime`). Their rows stay dimmed;
   * without it, a family that is not ready reads as a missing sign-in.
   */
  providerRuntimeMissing?: Partial<Record<ProviderFamily, true>>;
  onOpenSignIn?: (family?: ProviderFamily, authTypes?: readonly AuthType[]) => void;
  hideSignInFamilies?: readonly ProviderFamily[];
  onRuntimeCatalogRefreshed?: (
    provider: AgentChatModelCatalogRefreshProvider,
    catalogScopeKey?: string,
  ) => void;
  /**
   * The machine whose catalog this picker describes. A runtime catalog is a
   * machine fact (local ollama/LM Studio endpoints, installed cursor-agent,
   * opencode inventory). Work composers pass the prompt-box / chat machine even
   * when it equals the global project tab — collapsing that to `null` shared
   * every same-tab catalog in one bucket and let tab switches show the wrong
   * list. `null`/omitted is only for surfaces with no composer machine
   * (Settings), which still use the window's bound runtime.
   */
  /**
   * Optional override for the runtime catalog cache bucket. Personal Chats pass
   * a machine-scoped key so switching remote targets does not reuse another
   * machine's inventory.
   */
  catalogScopeKey?: string;
  runtimePin?: OpenProjectBinding | null;
  constrainToAvailableModelIds?: boolean;
  /**
   * The constrained allow-list belongs to a cloud catalog (DAEX Cloud, Cursor
   * Cloud), not `runtimePin`'s machine, so `runtimePin`'s local runtime catalog
   * must not filter rows out of it.
   */
  skipRuntimeCatalogFilter?: boolean;
  /**
   * Fast mode lives inside the picker (a per-row affordance plus a " Fast"
   * suffix on the trigger) so every surface that mounts a ModelPicker gets it
   * without building its own chip. Omitting `onFastModeChange` (and, on a
   * locked account, `onFastModeLocked`) renders no fast affordance at all.
   */
  fastMode?: boolean;
  /**
   * The faster tier Fast is on. Passing it (null included) opts the surface in
   * to Ultrafast: a model whose catalog offers it cycles its chip Off → Fast →
   * Ultrafast, and the tier arrives as `onFastModeChange`'s second argument.
   * Omit it on a surface that cannot carry the tier, so the chip stays Fast.
   */
  fastTier?: FastTier | null;
  /**
   * The tier the server last reported for this chat's Fast. Passing it puts a
   * badge on the selected row so a tier the server declined or downgraded is
   * visible instead of the chip silently claiming the request.
   */
  effectiveFastTier?: string | null;
  onFastModeChange?: (next: boolean, tier?: FastTier) => void;
  /** @deprecated Older alias for {@link ModelPickerProps.fastMode}. */
  fastModeActive?: boolean;
  /** @deprecated Older alias for {@link ModelPickerProps.onFastModeChange}. */
  onFastModeToggle?: (next: boolean) => void;
  /**
   * Overrides the descriptor-derived capability for the trigger suffix only —
   * callers that resolve models outside the registry (batch launch) still know
   * better than `modelSupportsFastMode` for the *selected* model.
   */
  fastModeSupported?: boolean;
  /**
   * Why Fast cannot run with the selected model's other picks (an OpenCode
   * effort with no Fast route). The trigger drops its Fast suffix and the
   * selected row's chip shows the reason and cannot turn Fast on.
   */
  fastModeUnavailableReason?: string | null;
  /**
   * Whether this ADE account allows Fast at all. False never turns Fast on:
   * without `onFastModeLocked` the popover has no Fast half, and with it the
   * Fast chips stay but call `onFastModeLocked` instead. Absent means allowed,
   * which is what older surfaces and older hosts assume.
   */
  fastModeAllowed?: boolean;
  /**
   * Called when the user tries to turn Fast on while the account does not
   * allow it. The popover closes first; the caller asks to open Settings.
   */
  onFastModeLocked?: () => void;
  /** Cursor Cloud's nullable three-state service-tier control. */
  serviceTierMode?: boolean;
  serviceTier?: CursorCloudServiceTier | null;
  onServiceTierChange?: (next: CursorCloudServiceTier | null) => void;
  copilotContextTier?: "default" | "long_context";
  onCopilotContextTierChange?: (modelId: string, next: "default" | "long_context") => void;
  allowCliOnlyModels?: boolean;
  /**
   * Whether the Custom rail entry is offered at all. It shows in chat and CLI
   * mode alike; see `harnessLaunchMode` for how CLI mode differs.
   */
  listsHarnessPresets?: boolean;
  /**
   * Chat or tracked CLI. In CLI mode the Custom tab lists the CLIs that take no
   * endpoint from a launch (`shared/harnessPresetCliGate.ts`) as unavailable,
   * with the reason, instead of letting a pick be silently dropped. Defaults
   * from `allowCliOnlyModels`.
   */
  harnessLaunchMode?: "chat" | "cli";
  /** The saved preset or ad-hoc route id the surface runs on (highlights it in Custom). */
  activePresetId?: string | null;
  cursorAvailabilityMode?: "chat" | "cli" | "all";
  /**
   * Hide permission-related rail/picker rows when the caller already pins the
   * permission tier, so the user only chooses model + fast-mode + reasoning.
   * Forwarded to {@link ModelPickerContent} via the `hidePermissionRail` prop.
   */
  hidePermissionRail?: boolean;
  /** Opens Settings › Providers › Custom from the Custom empty state. */
  onOpenHarnessSettings?: () => void;
  /**
   * The surface starts or runs a chat a person watches, so it may offer ADE
   * Free Models (`shared/adeFreeModels.ts`): the ones the account lists as
   * available, on any machine. Never in CLI mode. The first pick opens the
   * one-time sheet (`AdeFreeModelsConsentDialog`); the model is picked only
   * after a yes.
   */
  offersAdeFreeModels?: boolean;
  /**
   * The chat reports to its parent (`chatReportsToParent`), so it never runs
   * an ADE Free Model: their rows stay listed but look unavailable with the
   * reason, and a pick only says why (no unlock or consent sheet).
   */
  adeFreeModelsBlockedInChat?: boolean;
  /**
   * The chat runs where OpenCode is always there (a new chat on ADE Cloud),
   * not on `runtimePin`'s machine: free models never read as needing OpenCode
   * there, and that machine is not probed for them.
   */
  openCodeAssumed?: boolean;
  className?: string;
  triggerClassName?: string;
  openRequestKey?: number;
  onOpenRequestHandled?: () => void;
};

/**
 * Copilot's rows in the order its catalog gives them (Copilot's own picker
 * order: Copilot Fusion, then its Powerful, Versatile and Lightweight groups,
 * models being retired last), in the slots Copilot rows already hold. Every
 * other row keeps its place.
 */
function withCopilotCatalogOrder(models: ModelDescriptor[], catalog: readonly ModelDescriptor[]): ModelDescriptor[] {
  const rank = new Map<string, number>();
  for (const model of catalog) if (model.family === "github-copilot") rank.set(model.id, rank.size);
  if (rank.size === 0) return models;
  const copilot = models
    .filter((model) => model.family === "github-copilot")
    .sort((a, b) => (rank.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (rank.get(b.id) ?? Number.MAX_SAFE_INTEGER));
  let next = 0;
  return models.map((model) => (model.family === "github-copilot" ? copilot[next++]! : model));
}

export const ModelPicker = memo(function ModelPicker({
  value,
  emptyLabel = "Select model",
  onChange,
  activePreset = null,
  compact = false,
  disabled = false,
  availableModelIds,
  catalogMode,
  filter,
  unsupportedProviderReason,
  models,
  providerAuthStatus,
  providerRuntimeMissing,
  onOpenSignIn,
  hideSignInFamilies,
  onRuntimeCatalogRefreshed,
  runtimePin,
  constrainToAvailableModelIds = false,
  skipRuntimeCatalogFilter = false,
  fastMode,
  fastTier,
  effectiveFastTier = null,
  onFastModeChange,
  fastModeActive,
  onFastModeToggle,
  fastModeSupported: fastModeSupportedProp,
  fastModeUnavailableReason = null,
  fastModeAllowed = true,
  onFastModeLocked,
  serviceTierMode = false,
  serviceTier = null,
  onServiceTierChange,
  copilotContextTier = "default",
  onCopilotContextTierChange,
  allowCliOnlyModels = false,
  listsHarnessPresets = true,
  harnessLaunchMode = allowCliOnlyModels ? "cli" : "chat",
  activePresetId = null,
  cursorAvailabilityMode = allowCliOnlyModels ? "cli" : "chat",
  hidePermissionRail = false,
  onOpenHarnessSettings,
  offersAdeFreeModels = false,
  adeFreeModelsBlockedInChat = false,
  openCodeAssumed = false,
  className,
  triggerClassName,
  openRequestKey,
  onOpenRequestHandled,
  catalogScopeKey: catalogScopeKeyOverride,
}: ModelPickerProps) {
  const portalContainer = usePortalContainer();
  // The personal-chat surface passes its own scope key
  // (`personalChatCatalogScopeKey`), so the third arm that used to infer it
  // from the removed `surfaceKey` prop had no reachable caller left.
  const catalogScopeKey = catalogScopeKeyOverride
    ?? runtimePin?.key
    ?? DEFAULT_RUNTIME_CATALOG_SCOPE;
  // The scope KEY is the reactive input; the binding object itself is only a
  // routing payload. Reading it through a ref keeps `loadRuntimeCatalog` stable
  // across renders even if a caller hands us a fresh object each time, so an
  // open picker cannot be pushed into repeated cached-catalog fetches.
  const runtimePinRef = useRef<OpenProjectBinding | null>(runtimePin ?? null);
  runtimePinRef.current = runtimePin ?? null;
  // The tab and project this picker's own store holds (the nearest
  // `AppStoreProvider`), so a status re-read fills the bucket its hook reads.
  const tabBindingKey = useAppStore((state) => state.projectBinding?.key ?? null);
  const activeProjectRoot = useAppStore(selectActiveProjectRoot);
  const statusStoreRef = useRef({ tabBindingKey, activeProjectRoot });
  statusStoreRef.current = { tabBindingKey, activeProjectRoot };
  const catalogScopeKeyRef = useRef(catalogScopeKey);
  catalogScopeKeyRef.current = catalogScopeKey;
  const providerRefreshTokenRef = useRef(0);
  const [open, setOpen] = useState(false);
  // ADE Free Models come from the account (account level, no pin), read only
  // while the list is open: the ids it lists as available here, chat only.
  const adeFreeOffered = offersAdeFreeModels && harnessLaunchMode === "chat" && !allowCliOnlyModels;
  const adeFreeState = useCloudAccount(adeFreeOffered && open)?.freeModels ?? null;
  // Turned off in Settings (`declined`): no rows; the Settings card turns them back on.
  const adeFreeIdsKey = adeFreeOffered && adeFreeState?.available && adeFreeState.consent !== "declined"
    ? adeFreeState.modelIds.filter(isAdeFreeModelId).join("\n")
    : "";
  const adeFreeModelIds = useMemo(() => (adeFreeIdsKey ? adeFreeIdsKey.split("\n") : []), [adeFreeIdsKey]);
  const adeFreeConsentRef = useRef(adeFreeState?.consent ?? null);
  adeFreeConsentRef.current = adeFreeState?.consent ?? null;
  // Locked by the GitHub rule (`CloudFreeModelsState.locked`): the rows stay listed, shown locked, and a pick opens the unlock sheet.
  const adeFreeLocked = adeFreeIdsKey !== "" && adeFreeState?.locked != null;
  const adeFreeLockedRef = useRef(adeFreeLocked);
  adeFreeLockedRef.current = adeFreeLocked;
  const adeFreeBlocked = adeFreeIdsKey !== "" && adeFreeModelsBlockedInChat;
  // The chat's own answer, not the picker's account state: a closed picker
  // drops that state, and a pick that waited on a sheet checks the chat again.
  const adeFreeBlockedInChatRef = useRef(adeFreeModelsBlockedInChat);
  adeFreeBlockedInChatRef.current = adeFreeModelsBlockedInChat;
  // The chat's block wins over the account's lock: unlocking would not let this chat run them.
  const adeFreeLock = useMemo<AdeFreeRowLock | null>(() => {
    if (adeFreeBlocked) return { line: ADE_FREE_MODELS_REPORTING_ROW_LINE, dimmed: true };
    if (!adeFreeLocked) return null;
    const line = adeFreeState?.locked?.reason === "checking" ? "Checking your GitHub account…" : "Add a card to unlock";
    return { line, dimmed: false };
  }, [adeFreeBlocked, adeFreeLocked, adeFreeState?.locked?.reason]);
  /**
   * The rendered catalog is tagged with the machine it came from, and a tag
   * mismatch is resolved synchronously against that machine's bucket.
   *
   * Holding a bare catalog in state let one render pair the PREVIOUS machine's
   * catalog with the NEW scope key, and `descriptorsFromAgentChatModelCatalog`
   * writes as it parses — so that render filed machine A's descriptors under
   * machine B, permanently for any model B does not also report. Deriving the
   * value instead of syncing it in an effect makes the pairing impossible, and
   * a late in-flight response tagged with the old machine simply never shows.
   */
  const [runtimeCatalogState, setRuntimeCatalogState] = useState<{
    scopeKey: string;
    catalog: AgentChatModelCatalog | null;
  }>(() => ({ scopeKey: catalogScopeKey, catalog: getSharedRuntimeCatalog(catalogScopeKey) }));
  const runtimeCatalog = runtimeCatalogState.scopeKey === catalogScopeKey
    ? runtimeCatalogState.catalog
    : getSharedRuntimeCatalog(catalogScopeKey);
  const setRuntimeCatalog = useCallback((catalog: AgentChatModelCatalog | null) => {
    setRuntimeCatalogState({ scopeKey: catalogScopeKey, catalog });
  }, [catalogScopeKey]);
  // Another surface (the "@" menu, Settings › Providers) can load or refresh
  // this machine's bucket while the picker is mounted: follow it.
  const sharedCatalogVersion = useRuntimeCatalogVersion(catalogScopeKey);
  useEffect(() => {
    const shared = getSharedRuntimeCatalog(catalogScopeKey);
    if (!shared) return;
    setRuntimeCatalogState((current) => (
      current.scopeKey === catalogScopeKey && current.catalog === shared
        ? current
        : { scopeKey: catalogScopeKey, catalog: shared }
    ));
  }, [catalogScopeKey, sharedCatalogVersion]);
  const [refreshingProvider, setRefreshingProvider] = useState<AgentChatModelCatalogRefreshProvider | null>(null);
  const [refreshErrorProvider, setRefreshErrorProvider] = useState<AgentChatModelCatalogRefreshProvider | null>(null);
  const { recents } = useModelRecents({ hydrate: open });

  useEffect(() => {
    if (openRequestKey == null) return;
    if (!disabled) {
      setOpen(true);
    }
    onOpenRequestHandled?.();
  }, [disabled, onOpenRequestHandled, openRequestKey]);

  // Which cursor discovery source this picker surface needs synchronously:
  // chat surfaces run models through the SDK, CLI lane drafts through the
  // cursor-agent CLI. The host probes only this source and lets the other
  // revalidate in the background, so a chat refresh never waits on a CLI spawn.
  const cursorSource = cursorAvailabilityMode === "cli"
    ? "cli" as const
    : cursorAvailabilityMode === "all"
      ? undefined
      : "sdk" as const;

  const loadRuntimeCatalog = useCallback(async (args: {
    mode: "cached" | "refresh-stale" | "force";
    refreshProvider?: AgentChatModelCatalogRefreshProvider;
    userRefresh?: boolean;
  }): Promise<AgentChatModelCatalog | null> => {
    const cursorFlavor = args.refreshProvider === "cursor" ? cursorSource : undefined;
    const shared = getSharedRuntimeCatalog(catalogScopeKey);
    if (args.mode === "cached" && shared) {
      setRuntimeCatalog(shared);
      return shared;
    }
    if (args.mode === "refresh-stale" && args.refreshProvider && shared) {
      setRuntimeCatalog(shared);
      if (runtimeCatalogProviderIsFresh(args.refreshProvider, cursorFlavor, catalogScopeKey)) {
        setRefreshErrorProvider((current) => current === args.refreshProvider ? null : current);
        return { ...shared, stale: false };
      }
    }

    // The fetch, the request-key dedup and the bucket claim live in
    // `sharedCatalogFetch` so the wizard's model select runs the identical
    // protocol. Only the picker's own state lands here.
    const result = await fetchSharedRuntimeCatalog({
      scopeKey: catalogScopeKey,
      mode: args.mode,
      ...(args.refreshProvider ? { refreshProvider: args.refreshProvider } : {}),
      ...(cursorFlavor ? { cursorSource: cursorFlavor } : {}),
      ...(args.userRefresh ? { userRefresh: true } : {}),
      pin: runtimePinRef.current,
    });
    if (result.status === "unavailable") return null;
    if (catalogScopeKeyRef.current !== catalogScopeKey) {
      return result.status === "ok" ? result.catalog : null;
    }
    if (result.status === "error") {
      // Keep the last catalog visible; renderer fallbacks cover older runtimes.
      if (args.refreshProvider) setRefreshErrorProvider(args.refreshProvider);
      return null;
    }
    setRuntimeCatalog(result.catalog);
    if (args.refreshProvider) {
      setRefreshErrorProvider((current) => current === args.refreshProvider ? null : current);
    }
    return result.catalog;
  }, [catalogScopeKey, cursorSource, setRuntimeCatalog]);

  useEffect(() => {
    providerRefreshTokenRef.current += 1;
    setRefreshingProvider(null);
  }, [catalogScopeKey]);

  // Copilot's Auto row gets its name ("Copilot Fusion") and its profiles only
  // from the account's catalog, so a chat on it reads the list while closed.
  const needsCatalogClosed = value === "github-copilot/auto" && !runtimeCatalog;
  useEffect(() => {
    if (!open && !needsCatalogClosed) return;
    void loadRuntimeCatalog({ mode: "cached" });
  }, [loadRuntimeCatalog, needsCatalogClosed, open]);

  const handleProviderRailSelect = useCallback((family: ProviderFamily, options?: { force?: boolean }) => {
    const refreshProvider = refreshProviderForFamily(family);
    const force = options?.force === true;
    if (refreshProvider) {
      void (async () => {
        const scopeAtRefresh = catalogScopeKey;
        const refreshToken = ++providerRefreshTokenRef.current;
        const cursorFlavor = refreshProvider === "cursor" ? cursorSource : undefined;
        const shared = getSharedRuntimeCatalog(catalogScopeKey);
        if (shared) {
          setRuntimeCatalog(shared);
          if (!force && runtimeCatalogProviderIsFresh(refreshProvider, cursorFlavor, catalogScopeKey)) {
            setRefreshErrorProvider((current) => current === refreshProvider ? null : current);
            setRefreshingProvider((current) => (
              providerRefreshTokenRef.current === refreshToken ? null : current
            ));
            return;
          }
        }
        setRefreshErrorProvider((current) => current === refreshProvider ? null : current);
        setRefreshingProvider(refreshProvider);
        try {
          // `force` is a person's Refresh or Retry; the forced read that
          // follows a stale answer below is not, so it does not say so.
          const immediate = await loadRuntimeCatalog(force
            ? { mode: "force", refreshProvider, userRefresh: true }
            : { mode: "refresh-stale", refreshProvider });
          if (!immediate) return;
          if (!force && immediate.stale === true) {
            const forced = await loadRuntimeCatalog({ mode: "force", refreshProvider });
            if (!forced) return;
          }
          if (catalogScopeKeyRef.current !== scopeAtRefresh) return;
          // The refresh may have found the provider signed in or installed;
          // the rows stay dimmed until the status this window holds says so.
          // The status is the machine's, not this provider's, so it is read
          // again even when the person has moved to another provider since.
          if (!isPersonalChatCatalogScopeKey(scopeAtRefresh)) {
            revalidateProviderAuthStatus(runtimePinRef.current, statusStoreRef.current);
          }
          if (providerRefreshTokenRef.current !== refreshToken) return;
          onRuntimeCatalogRefreshed?.(refreshProvider, scopeAtRefresh);
        } finally {
          setRefreshingProvider((current) => {
            if (providerRefreshTokenRef.current !== refreshToken) return current;
            return current === refreshProvider ? null : current;
          });
        }
      })();
    }
  }, [catalogScopeKey, cursorSource, loadRuntimeCatalog, onRuntimeCatalogRefreshed, setRuntimeCatalog]);

  const catalogModels = useMemo(
    () => descriptorsFromAgentChatModelCatalog(runtimeCatalog, filter, catalogScopeKey),
    [catalogScopeKey, filter, runtimeCatalog],
  );

  const modelList = useMemo<readonly ModelDescriptor[]>(() => {
    const constrainedAvailable = constrainToAvailableModelIds
      ? new Set((availableModelIds ?? []).map((id) => id.trim()).filter(Boolean))
      : null;
    if (models && models.length) {
      if (!constrainedAvailable) return models;
      const constrainedModels = models.filter((model) => constrainedAvailable.has(model.id.trim()));
      if (constrainedModels.length > 0) return constrainedModels;
    }
    const selectedValue = (() => {
      if (!constrainedAvailable) return value;
      const normalizedValue = value.trim();
      if (!normalizedValue) return "";
      return constrainedAvailable.has(normalizedValue) ? normalizedValue : "";
    })();
    const selectorModels = mergeSelectorModels(
      availableModelIds,
      selectedValue,
      filter,
      constrainToAvailableModelIds ? "available-only" : catalogMode,
      catalogScopeKey,
    );
    if (constrainToAvailableModelIds && skipRuntimeCatalogFilter) return selectorModels;
    const fallbackModels = filterFallbackModelsToRuntimeCatalog(
      selectorModels,
      catalogModels.models,
    );
    if (catalogModels.models.length === 0) return fallbackModels;
    if (constrainToAvailableModelIds) return fallbackModels;
    const merged = new Map<string, ModelDescriptor>();
    for (const model of fallbackModels) merged.set(model.id, model);
    for (const model of catalogModels.models) merged.set(model.id, model);
    return withCopilotCatalogOrder([...merged.values()], catalogModels.models);
  }, [models, availableModelIds, value, filter, catalogMode, catalogModels.models, catalogScopeKey, constrainToAvailableModelIds, skipRuntimeCatalogFilter]);

  const effectiveValue = useMemo<string>(() => {
    if (value && value.length > 0) return value;
    if (recents.length > 0) {
      const fromRecents = recents.find((id) => modelList.some((m) => m.id === id));
      if (fromRecents) return fromRecents;
      return recents[0] ?? "";
    }
    const firstModel = modelList[0];
    return firstModel ? firstModel.id : "";
  }, [value, recents, modelList]);

  // `runtimeCatalog`: a refresh of this machine's catalog (Settings, another
  // surface) can change the selected model's label and Fast/tier support.
  const selectedModel = useMemo<ModelDescriptor | undefined>(() => {
    if (!value) return undefined;
    return resolveModelDescriptorWithRuntimeCatalog(value, catalogScopeKey)
      ?? createUnknownModelPlaceholder(value);
  }, [catalogScopeKey, runtimeCatalog, value]);

  const availableSet = useMemo(() => {
    const ids = constrainToAvailableModelIds || !runtimeCatalog
      ? availableModelIds
      : catalogModels.availableModelIds;
    if (!ids) return null;
    return new Set(ids.map((id) => id.trim()).filter(Boolean));
  }, [availableModelIds, catalogModels.availableModelIds, constrainToAvailableModelIds, runtimeCatalog]);

  const isAvailable = useCallback(
    (modelId: string): boolean => {
      if (!availableSet) return true;
      return availableSet.has(modelId);
    },
    [availableSet],
  );

  // A locked account keeps the Fast chips, but pressing one asks the caller to
  // send the user to Settings instead of turning anything on.
  const fastModeLocked = !fastModeAllowed && onFastModeLocked != null;
  const handleFastModeLocked = useCallback(() => {
    setOpen(false);
    onFastModeLocked?.();
  }, [onFastModeLocked]);

  const handleSelect = useCallback(
    (modelId: string, options?: ModelPickerSelection) => {
      // The permission, not the callback, is the lock: a selection that asks
      // for Fast on a locked account goes through at Standard.
      const asksForFast = options != null && (options.fastMode || options.serviceTier === "fast");
      const selection = !fastModeAllowed && asksForFast
        ? {
          ...options,
          fastMode: false,
          ...(options.serviceTier === "fast" ? { serviceTier: "standard" as const } : {}),
        }
        : options;
      // A chat that reports to its parent never runs one: say why, pick nothing.
      const refusedInThisChat = (): boolean => {
        if (!isAdeFreeModelId(modelId) || !adeFreeBlockedInChatRef.current) return false;
        showToast({
          id: "model-picker-ade-free-blocked",
          tone: "warning",
          title: "This model is not available in this chat",
          message: ADE_FREE_MODELS_REPORTING_CHAT_MESSAGE,
        });
        return true;
      };
      // Also after a sheet: the chat may have started to report while it was open.
      const commit = () => {
        if (refusedInThisChat()) return;
        if (selection) onChange(modelId, selection);
        else onChange(modelId);
      };
      if (refusedInThisChat()) return;
      // A locked ADE Free Model is never picked: the unlock sheet first, then
      // the consent sheet if the account hasn't said yes, then the pick.
      if (isAdeFreeModelId(modelId) && adeFreeLockedRef.current) {
        setOpen(false);
        void askAdeFreeModelsUnlock().then(async (unlocked) => {
          if (!unlocked || !unlocked.available || !unlocked.modelIds.includes(modelId)) return;
          if (unlocked.consent !== "granted" && !(await askAdeFreeModelsConsent())) return;
          commit();
        });
        return;
      }
      // An ADE Free Model before the account's yes: the sheet first, and the pick only after a yes.
      if (isAdeFreeModelId(modelId) && adeFreeConsentRef.current !== "granted") {
        setOpen(false);
        void askAdeFreeModelsConsent().then((granted) => {
          if (granted) commit();
        });
        return;
      }
      if (selection) {
        onChange(modelId, selection);
      } else {
        onChange(modelId);
      }
      setOpen(false);
    },
    [fastModeAllowed, onChange],
  );

  const handleRequestClose = useCallback(() => {
    setOpen(false);
  }, []);

  /**
   * The harnesses empty state's CTA. The picker closes itself first for the
   * same reason the sign-in CTA does: the destination is a full page, and a
   * popover left open over it outlives the screen it was anchored to.
   */
  const handleOpenHarnessSettings = useCallback(() => {
    setOpen(false);
    onOpenHarnessSettings?.();
  }, [onOpenHarnessSettings]);

  const handleOpenSignIn = useCallback((family?: ProviderFamily, authTypes?: readonly AuthType[]) => {
    setOpen(false);
    if (authTypes == null) {
      onOpenSignIn?.(family);
      return;
    }
    onOpenSignIn?.(family, authTypes);
  }, [onOpenSignIn]);

  // Two modes, one bit. `onFastModeChange` means the picker owns fast mode
  // (per-row affordance + trigger suffix); the deprecated `onFastModeToggle`
  // keeps the old sibling chip alive for surfaces that have not migrated yet.
  // A locked account reports Fast off no matter what a stored session says:
  // the brain will not send the tier, so drawing it as on would be a lie.
  const fastModeOn = fastModeAllowed ? (fastMode ?? fastModeActive ?? false) : false;
  // Fast that cannot run is not shown as the selection's mode.
  const fastModeSupported = fastModeUnavailableReason ? false : fastModeSupportedProp;
  const legacyFastChip = fastModeAllowed && !onFastModeChange && typeof onFastModeToggle === "function";
  const legacyFastSupported = legacyFastChip
    && (fastModeSupported ?? modelSupportsFastMode(selectedModel));
  const serviceTierSupported = serviceTierMode
    && (modelSupportsServiceTier(selectedModel, "fast") || modelSupportsServiceTier(selectedModel, "standard"));
  // A locked account shows Standard even if the chat's stored cloud tier is
  // fast, and the callback below cannot send fast either.
  const serviceTierForDisplay = fastModeAllowed
    ? serviceTier
    : serviceTier === "fast" ? "standard" : serviceTier;

  return (
    <div className={cn("inline-flex items-center gap-1.5", className)}>
      <Popover.Root
        open={open}
        onOpenChange={(next) => {
          if (disabled) {
            setOpen(false);
            return;
          }
          const shared = getSharedRuntimeCatalog(catalogScopeKey);
          if (next && shared) {
            setRuntimeCatalog(shared);
          }
          setOpen(next);
        }}
      >
        <Popover.Trigger asChild>
          <ModelPickerTrigger
            model={selectedModel}
            value={value}
            emptyLabel={emptyLabel}
            {...(activePreset ? { activePreset } : {})}
            compact={compact}
            disabled={disabled}
            open={open}
            fastMode={fastModeOn && !legacyFastChip}
            fastTier={fastTier ?? null}
            {...(typeof fastModeSupported === "boolean" ? { fastModeSupported } : {})}
            {...(serviceTierMode ? { serviceTier: serviceTierForDisplay, serviceTierSupported } : {})}
            className={triggerClassName}
          />
        </Popover.Trigger>
        {/* Inside a dialog, portal into it: a modal dialog blocks pointer
            events and focus everywhere outside its content. */}
        <Popover.Portal container={portalContainer ?? undefined}>
          <Popover.Content
            side="bottom"
            align="start"
            sideOffset={6}
            collisionPadding={8}
            avoidCollisions
            className="outline-none"
            style={{ zIndex: Z_LAYERS.popover }}
            onCloseAutoFocus={(event) => {
              // Keep focus that went somewhere else (the host's prompt box, an
              // outside click). Focus that fell to the page after a keyboard
              // pick or Escape goes back to the trigger (Radix's default).
              const active = document.activeElement;
              if (active && active !== document.body) event.preventDefault();
            }}
          >
            {open ? (
              <ModelPickerContent
                catalogScopeKey={catalogScopeKey}
                value={value}
                openAtValue={effectiveValue}
                models={modelList}
                isAvailable={isAvailable}
                {...(providerAuthStatus ? { providerAuthStatus } : {})}
                {...(providerRuntimeMissing ? { providerRuntimeMissing } : {})}
                onSelect={handleSelect}
                onRequestClose={handleRequestClose}
                {...(onOpenHarnessSettings ? { onOpenHarnessSettings: handleOpenHarnessSettings } : {})}
                onProviderRailSelect={handleProviderRailSelect}
                refreshingProvider={refreshingProvider}
                refreshErrorProvider={refreshErrorProvider}
                hidePermissionRail={hidePermissionRail}
                allowCliOnlyModels={allowCliOnlyModels}
                listsHarnessPresets={listsHarnessPresets}
                harnessLaunchMode={harnessLaunchMode}
                activePresetId={activePresetId}
                cursorAvailabilityMode={cursorAvailabilityMode}
                allowRegistryExpansion={!constrainToAvailableModelIds}
                fastMode={fastModeOn}
                fastTier={fastTier ?? null}
                ultrafastEnabled={fastTier !== undefined}
                effectiveFastTier={effectiveFastTier}
                {...(typeof fastModeSupported === "boolean" ? { fastModeSupported } : {})}
                {...(!serviceTierMode && onFastModeChange && fastModeAllowed ? { onFastModeChange } : {})}
                {...(fastModeLocked ? { onFastModeLocked: handleFastModeLocked } : {})}
                {...(fastModeUnavailableReason ? { fastModeUnavailableReason } : {})}
                {...(serviceTierMode ? {
                  serviceTierMode: true,
                  serviceTier: serviceTierForDisplay,
                  onServiceTierChange: (modelId: string, next: CursorCloudServiceTier | null) => {
                    const nextTier = fastModeAllowed ? next : "standard";
                    const model = modelList.find((entry) => entry.id === modelId);
                    if (!model) return;
                    if (modelId === value) {
                      onServiceTierChange?.(nextTier);
                      return;
                    }
                    onChange(modelId, { fastMode: nextTier === "fast", serviceTier: nextTier });
                    setOpen(false);
                  },
                } : {})}
                {...(onCopilotContextTierChange ? { copilotContextTier, onCopilotContextTierChange } : {})}
                {...(filter ? { registryFilter: filter } : {})}
                {...(unsupportedProviderReason ? { unsupportedProviderReason } : {})}
                {...(onOpenSignIn ? { onOpenSignIn: handleOpenSignIn } : {})}
                {...(hideSignInFamilies ? { hideSignInFamilies } : {})}
                {...(runtimePin ? { runtimePin } : {})}
                {...(adeFreeModelIds.length > 0 ? { adeFreeModelIds } : {})}
                {...(adeFreeLock ? { adeFreeLock } : {})}
                {...(openCodeAssumed ? { openCodeAssumed } : {})}
              />
            ) : null}
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
      {legacyFastSupported ? (
        <LegacyFastModeButton
          active={fastModeOn}
          disabled={disabled}
          compact={compact}
          onToggle={onFastModeToggle}
        />
      ) : null}
    </div>
  );
});

/** @deprecated Sibling chip for surfaces still on `onFastModeToggle`. */
const LegacyFastModeButton = memo(function LegacyFastModeButton({
  active,
  disabled,
  compact,
  onToggle,
}: {
  active: boolean;
  disabled: boolean;
  compact: boolean;
  onToggle?: (next: boolean) => void;
}) {
  return (
    <button
      type="button"
      data-model-picker-fast-toggle="true"
      aria-label="Fast mode"
      aria-pressed={active}
      title={active ? "Fast mode on" : "Enable fast mode"}
      disabled={disabled || !onToggle}
      onClick={() => onToggle?.(!active)}
      className={cn(
        "inline-flex shrink-0 items-center justify-center rounded-md border font-sans font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-45",
        compact
          ? "ade-chat-composer-fast-toggle h-6 gap-0.5 px-1.5 text-[9px]"
          : "h-8 gap-1 px-2 text-[11px]",
        active
          ? "border-amber-300/30 bg-amber-400/12 text-amber-100 shadow-[0_0_0_1px_rgba(251,191,36,0.08)]"
          : "border-fg/[0.07] bg-fg/[0.025] text-muted-fg/60 hover:bg-fg/[0.06] hover:text-fg/80",
      )}
    >
      <Lightning size={compact ? 10 : 13} weight="fill" />
      <span className={cn(compact ? "ade-chat-composer-fast-label" : undefined)}>Fast</span>
    </button>
  );
});

/**
 * Whether the trigger is showing a fast-mode selection — drives both the
 * " Fast" suffix and the lightning glyph so the two can never disagree.
 */
export function modelPickerTriggerIsFast({
  model,
  fastMode = false,
  fastModeSupported,
}: {
  model: ModelDescriptor | undefined;
  fastMode?: boolean;
  fastModeSupported?: boolean;
}): boolean {
  if (!model || !fastMode) return false;
  return fastModeSupported ?? modelSupportsFastMode(model);
}

/**
 * Trigger label for a picker. Kept pure (and glyph-free — the lightning is
 * rendered separately and is presentational) so the " Fast" suffix rule stays
 * testable without mounting the popover.
 */
export function composeModelPickerTriggerLabel({
  model,
  value,
  fastMode = false,
  fastTier = null,
  fastModeSupported,
  serviceTier,
  serviceTierSupported,
  presetName,
  emptyLabel = "Select model",
}: {
  model: ModelDescriptor | undefined;
  value: string;
  fastMode?: boolean;
  /** Ultrafast names itself on the trigger; it applies only where the model offers it. */
  fastTier?: FastTier | null;
  fastModeSupported?: boolean;
  serviceTier?: CursorCloudServiceTier | null;
  serviceTierSupported?: boolean;
  /** A chat launched from a saved preset is named by the preset, not the model. */
  presetName?: string | null;
  /** The label while `value` is empty; see `ModelPickerProps.emptyLabel`. */
  emptyLabel?: string;
}): string {
  // The preset's name replaces the model id outright rather than joining it.
  // The trigger is 152px; "Opus on work · claude-opus-4-5-20260101" truncates to
  // neither, while the name alone is the thing the user chose and recognises.
  // The model still reaches them — it is the trigger's `title`.
  const preset = presetName?.trim();
  if (preset) return preset;
  const base = model?.displayName ?? (value.trim() || emptyLabel);
  if (serviceTier && (serviceTierSupported ?? modelSupportsServiceTier(model, serviceTier))) {
    return `${base} ${serviceTier === "fast" ? "Fast" : "Standard"}`;
  }
  const fast = modelPickerTriggerIsFast({
    model,
    fastMode,
    ...(typeof fastModeSupported === "boolean" ? { fastModeSupported } : {}),
  });
  if (!fast) return base;
  return fastTier === "ultrafast" && modelSupportsUltrafast(model) ? `${base} Ultrafast` : `${base} Fast`;
}

type TriggerProps = {
  model: ModelDescriptor | undefined;
  value: string;
  emptyLabel: string;
  activePreset?: ModelPickerActivePreset | null;
  compact: boolean;
  disabled: boolean;
  open: boolean;
  fastMode: boolean;
  fastTier?: FastTier | null;
  fastModeSupported?: boolean;
  serviceTier?: CursorCloudServiceTier | null;
  serviceTierSupported?: boolean;
  className?: string;
};

const ModelPickerTrigger = memo(
  forwardRef<HTMLButtonElement, TriggerProps & React.ButtonHTMLAttributes<HTMLButtonElement>>(
    function ModelPickerTrigger(
      { model, value, emptyLabel, activePreset, compact, disabled, open, fastMode, fastTier, fastModeSupported, serviceTier, serviceTierSupported, className, ...rest },
      ref,
    ) {
      const label = composeModelPickerTriggerLabel({
        model,
        value,
        emptyLabel,
        ...(activePreset?.name ? { presetName: activePreset.name } : {}),
        fastMode,
        fastTier: fastTier ?? null,
        ...(typeof fastModeSupported === "boolean" ? { fastModeSupported } : {}),
        ...(serviceTierSupported !== undefined ? { serviceTier, serviceTierSupported } : {}),
      });
      const showFastGlyph = modelPickerTriggerIsFast({
        model,
        fastMode,
        ...(typeof fastModeSupported === "boolean" ? { fastModeSupported } : {}),
      });
      return (
        <button
          {...rest}
          ref={ref}
          type="button"
          data-model-picker-trigger="true"
          data-state={open ? "open" : "closed"}
          disabled={disabled}
          aria-label={`Select model (current: ${label})`}
          // The model the preset runs, where the label had no room for it.
          {...(activePreset ? { title: `${activePreset.name} — ${model?.displayName ?? value}` } : {})}
          aria-haspopup="dialog"
          aria-expanded={open}
          className={cn(
            "inline-flex min-w-0 items-center gap-1.5 rounded-md border font-sans transition-colors duration-150",
            compact
              ? "h-6 px-1 text-[9px]"
              : "h-8 px-2 text-[11px] sm:text-[12px]",
            "border-fg/[0.06] bg-fg/[0.03] text-fg/80",
            "hover:border-violet-400/20 hover:bg-violet-500/[0.06] hover:text-fg",
            open && "border-violet-400/30 bg-violet-500/[0.08] text-fg",
            disabled && "cursor-not-allowed opacity-60 hover:border-fg/[0.06] hover:bg-fg/[0.03]",
            className,
          )}
        >
          {activePreset ? (
            <HarnessLogo
              logo={activePreset.logo}
              size={compact ? 11 : 13}
              accentColor={activePreset.accentColor ?? null}
              className="shrink-0"
            />
          ) : model ? (
            <ModelRowLogo
              modelFamily={model.family}
              cliCommand={model.cliCommand}
              modelId={model.id}
              providerModelId={model.providerModelId}
              // A DAEX Free Model wears the DAEX mark; other OpenCode routes keep OpenCode's.
              {...(model.openCodeProviderId === ADE_FREE_OPENCODE_PROVIDER_ID ? { openCodeProviderId: model.openCodeProviderId } : {})}
              size={compact ? 11 : 13}
              className="shrink-0"
            />
          ) : null}
          {showFastGlyph ? (
            // Presentational only — the accessible name already says "Fast".
            <Lightning
              size={compact ? 9 : 11}
              weight="fill"
              className="shrink-0 text-violet-300"
              aria-hidden
              data-model-picker-fast-glyph="true"
            />
          ) : null}
          <span className={cn("min-w-0 truncate font-medium leading-none", compact && "ade-chat-composer-model-label")}>{label}</span>
          <CaretDown
            size={compact ? 9 : 10}
            weight="bold"
            className={cn(
              "shrink-0 text-muted-fg/60 transition-transform duration-150",
              open && "rotate-180 text-fg/80",
            )}
          />
        </button>
      );
    },
  ),
);
