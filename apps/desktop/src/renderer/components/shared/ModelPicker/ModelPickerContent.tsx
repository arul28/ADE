import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { useHarnessPresets } from "../../settings/harnesses/useHarnessPresets";
import { harnessPresetMatchesQuery } from "../../../../shared/harnessPresets";
import { useVirtualizer } from "@tanstack/react-virtual";
import { ArrowClockwise, MagnifyingGlass } from "@phosphor-icons/react";
import {
  MODEL_REGISTRY,
  getModelById,
  modelSupportsFastMode,
  type FastTier,
  modelSupportsServiceTier,
  resolveCliProviderForModel,
  type AuthType,
  type ModelDescriptor,
  type ProviderFamily,
} from "../../../../shared/modelRegistry";
import type { CursorCloudServiceTier } from "../../../../shared/types/config";
import {
  MODEL_PICKER_PROVIDER_ORDER,
  type ProviderGroupKey,
} from "../../../../shared/modelCatalog";
import { cn } from "../../ui/cn";
import { MenuSettingsFooter } from "../../ui/MenuSettingsFooter";
import { POPOVER_SURFACE_CLASS } from "../../ui/paneMenuTokens";
import { cursorProviderAvailable } from "../../../lib/platform";
import { ModelListRow } from "./ModelListRow";
import { isPiRoutedModel, providerLabel, subProviderKey, subProviderLabel } from "./modelFacts";
import { ModelRowLogo, ProviderLogo } from "../ProviderLogos";
import {
  ModelPickerRail,
  railSelectionCatalogFamily,
  railSelectionFamily,
  railSelectionLabel,
  type AuthStatus,
  type RailEntry,
  type RailSelection,
} from "./ModelPickerRail";
import { ModelPickerEmptyState, ProviderRefreshError, type UnsupportedProviderNotice } from "./ModelPickerEmptyState";
import { useModelFavorites } from "./useModelFavorites";
import { useModelRecents } from "./useModelRecents";
import { useAuthOnlyFilter } from "./useAuthOnlyFilter";
import { useProviderAuthStatus } from "./useProviderAuthStatus";
import { scoreModelPickerSearch } from "./modelPickerSearch";
import { sortModelItems } from "./modelOrdering";
import { ProviderSetupBanner } from "./providerEmptyState";
import {
  filterFallbackModelsToRuntimeCatalog,
  type RuntimeCatalogModelDescriptor,
} from "./modelCatalog";
import type { AgentChatModelCatalogRefreshProvider, OpenProjectBinding } from "../../../../shared/types";
import { familyForRefreshProvider, refreshProviderForFamily } from "./runtimeCatalogCache";
import { CustomPickerPane } from "./CustomPickerPane";
import { FreeModelsEmptyState } from "./FreeModelsEmptyState";
import { familyToolProvider, ProviderToolGate } from "./ProviderToolGate";
import { useFreeModelsStatus } from "./useFreeModelsStatus";
import { freeModelEntry, freeModelSourceLabel, isFreeModel } from "../../../../shared/freeModels";
import { ADE_FREE_MODELS_SOURCE_ID, ADE_FREE_OPENCODE_PROVIDER_ID, isAdeFreeModelId } from "../../../../shared/adeFreeModels";
import { useSmartBalanceProviders } from "../../settings/providers/accounts/useProviderInstances";
import { isImeComposing } from "../../../lib/imeComposition";
import { useLatestCallback } from "../../../lib/stableIdentity";

/**
 * The two picker families that map onto a multi-account CLI provider.
 *
 * Only Claude and Codex can hold more than one local login, so only their rails
 * can carry the smart-balance note. Named here rather than derived so an
 * unrelated family can never inherit a sentence about accounts it does not have.
 */
const SMART_BALANCE_FAMILIES: Partial<Record<ProviderFamily, { provider: "claude" | "codex"; label: string }>> = {
  anthropic: { provider: "claude", label: "Claude Code" },
  openai: { provider: "codex", label: "Codex CLI" },
};

/** A row (48px, fixed in ModelListRow) plus its 2px gap. Exact, so rows are never measured. */
const MODEL_ROW_HEIGHT = 50;

// Order matters for rail layout — top-tier providers first, then routers,
// then local runtimes. Listed here (not derived from PROVIDER_LABELS) because
// PROVIDER_LABELS may include experimental entries we don't want surfaced.
// ACP CLI families (Qwen / Kimi / Grok / Copilot) are first-class rails so
// they stay reachable before catalog refresh, same as Cursor and Droid.
const PICKER_FAMILY_BY_GROUP: Record<ProviderGroupKey, ProviderFamily> = {
  claude: "anthropic",
  codex: "openai",
  muse: "muse",
  cursor: "cursor",
  opencode: "opencode",
  pi: "pi",
  copilot: "github-copilot",
  grok: "xai",
  droid: "factory",
  kimi: "moonshot",
  qwen: "qwen",
  devin: "devin",
  antigravity: "antigravity",
  ollama: "ollama",
  lmstudio: "lmstudio",
};

const ALL_PROVIDER_FAMILIES: readonly ProviderFamily[] = MODEL_PICKER_PROVIDER_ORDER.map(
  (groupKey) => PICKER_FAMILY_BY_GROUP[groupKey],
);

function refreshProviderLabel(provider: AgentChatModelCatalogRefreshProvider): string {
  // Refresh ids are not family keys (`kimi` is the `moonshot` family).
  return providerLabel(familyForRefreshProvider(provider) ?? provider);
}

function providerIsReady(status: AuthStatus | undefined): boolean {
  return status === "ok" || status === "limited";
}

/** Picker grouping follows the selected harness; model.family remains the
 * underlying provider family for capability and logo metadata. */
function pickerFamilyForModel(model: ModelDescriptor): ProviderFamily {
  return isPiRoutedModel(model) ? "pi" : model.family;
}

function providerAuthEstablishesModelAvailability(model: ModelDescriptor): boolean {
  if (isPiRoutedModel(model)) return true;
  const provider = resolveCliProviderForModel(model);
  return provider === "claude"
    || provider === "codex"
    || provider === "muse"
    || provider === "droid"
    || provider === "qwen"
    || provider === "kimi"
    || provider === "grok"
    || provider === "copilot"
    || provider === "devin"
    || provider === "antigravity";
}

// The runtime catalog flags a model as requiring configuration when it is
// listed but not usable yet (an unconfigured OpenCode sub-provider, a missing
// API key, etc.). This boolean is precomputed in modelCatalog.ts, so reading it
// here costs nothing on the hot render path — it just makes the annotation
// authoritative for the picker's dim + connect-routing decision.
function modelRequiresConfiguration(model: ModelDescriptor): boolean {
  return (model as RuntimeCatalogModelDescriptor).catalogRequiresConfiguration === true;
}

/**
 * What a picker row hands back.
 *
 * `presetId` is set only by the Custom tab, and it is the picker's own type
 * rather than a chat type: this module can describe "the user picked a saved
 * harness" without the chat contract growing a field before the launch path
 * that reads it exists.
 */
export type ModelPickerSelection = {
  fastMode: boolean;
  serviceTier?: CursorCloudServiceTier | null;
  /** Set when the selection came from a saved harness preset. */
  presetId?: string;
  /**
   * Set when the selection came from a row a stored API key makes reachable.
   * Never set together with `presetId`: a preset already names its own brain.
   */
  credentialId?: string;
  /** Set when the selection came from a Copilot row's context chip. */
  copilotContextTier?: "default" | "long_context";
};

export type ModelPickerContentProps = {
  /** The selected model; empty when the caller has none. Only this row is checked. */
  value: string;
  /**
   * Where the list opens when `value` is empty: a recent or first model. It
   * moves the tab and the scroll only; it is never shown as selected.
   */
  openAtValue?: string;
  models: readonly ModelDescriptor[];
  isAvailable: (modelId: string) => boolean;
  providerAuthStatus?: Partial<Record<ProviderFamily, AuthStatus>>;
  /**
   * Families whose runtime is not installed, from the same status as
   * `providerAuthStatus` (`familiesWithoutRuntime`). Their rows stay dimmed;
   * without it, a family that is not ready reads as a missing sign-in.
   */
  providerRuntimeMissing?: Partial<Record<ProviderFamily, true>>;
  onSelect: (modelId: string, options?: ModelPickerSelection) => void;
  onRequestClose: () => void;
  /** Opens Settings › Providers › Custom from the Custom empty state. */
  onOpenHarnessSettings?: () => void;
  /**
   * The runtime catalog bucket this picker reads. Forwarded to the preset rows
   * so a pinned picker names a runtime-only model instead of printing its slug.
   */
  catalogScopeKey?: string;
  /** `force` skips the freshness check (a runtime that just landed on the machine). */
  onProviderRailSelect?: (family: ProviderFamily, options?: { force?: boolean }) => void;
  /**
   * When true, hide any permission-related rail/picker rows so the user only
   * chooses model + fast-mode + reasoning, because the caller already pins the
   * permission tier.
   *
   * v1 ModelPickerContent does not render permission rows directly — the
   * permission picker lives in `AgentChatComposer.tsx` alongside the model
   * picker — so this flag is a forward-compat hook. It is propagated to
   * children that may render permission-aware affordances (e.g. sign-in
   * rails) so they can elide them when the permission tier is pinned.
   */
  hidePermissionRail?: boolean;
  refreshingProvider?: AgentChatModelCatalogRefreshProvider | null;
  refreshErrorProvider?: AgentChatModelCatalogRefreshProvider | null;
  onOpenSignIn?: (family?: ProviderFamily, authTypes?: readonly AuthType[]) => void;
  hideSignInFamilies?: readonly ProviderFamily[];
  allowCliOnlyModels?: boolean;
  /**
   * Whether this picker offers the Custom rail entry at all.
   *
   * False for a surface launching a tracked CLI. Four of the ten harnesses
   * take no key from the launch, so a preset chosen there would be silently
   * dropped — and offering a choice that is then ignored is worse than not
   * offering it. The launch path enforces the same rule
   * (`shared/harnessPresetCliGate.ts`); this is the half that keeps the user
   * from making the choice in the first place.
   */
  listsHarnessPresets?: boolean;
  /**
   * Whether this picker starts a chat or a tracked CLI. The Custom tab shows
   * in both; in CLI mode the CLIs that take no endpoint from the launch are
   * listed as unavailable with the reason.
   */
  harnessLaunchMode?: "chat" | "cli";
  /** The saved preset or ad-hoc route id the surface runs on, for the Custom tab's highlight. */
  activePresetId?: string | null;
  cursorAvailabilityMode?: "chat" | "cli" | "all";
  allowRegistryExpansion?: boolean;
  registryFilter?: (model: ModelDescriptor) => boolean;
  /** Explains why a provider family is excluded by this picker (e.g. scout eligibility). */
  unsupportedProviderReason?: (family: ProviderFamily) => UnsupportedProviderNotice | null;
  /**
   * Fast mode is a single bit on the surface, and it belongs to whichever model
   * is selected — so only the selected row ever draws an "on" chip. Without
   * `onFastModeChange` (or `onFastModeLocked` on a locked account) the surface
   * has not opted in and no row shows a fast affordance.
   */
  fastMode?: boolean;
  /** The selected model's Fast tier, when Fast is on. */
  fastTier?: FastTier | null;
  /** The surface can carry Fast's tier; only then do rows offer Ultrafast. */
  ultrafastEnabled?: boolean;
  /**
   * The tier the server last reported for this chat's Fast. Shown on the
   * selected row so a request the server declined or downgraded is visible.
   */
  effectiveFastTier?: string | null;
  onFastModeChange?: (next: boolean, tier?: FastTier) => void;
  /**
   * Set when the account does not allow Fast. The Fast chips still show, but a
   * press that would turn Fast on calls this instead, before anything is
   * selected or recorded as recent.
   */
  onFastModeLocked?: () => void;
  /** Why Fast cannot run with the selected model's other picks; shown on its chip. */
  fastModeUnavailableReason?: string | null;
  serviceTierMode?: boolean;
  serviceTier?: CursorCloudServiceTier | null;
  onServiceTierChange?: (modelId: string, next: CursorCloudServiceTier | null) => void;
  copilotContextTier?: "default" | "long_context";
  onCopilotContextTierChange?: (modelId: string, next: "default" | "long_context") => void;
  /** Prompt-box / chat machine for OpenCode-installed and auth probes. */
  runtimePin?: OpenProjectBinding | null;
  /**
   * The ADE Free Models this picker offers (`shared/adeFreeModels.ts`): the
   * ids the account lists as available here, already narrowed to chat. They
   * come from the account, not the machine's OpenCode list, so they show on
   * every machine; every other ADE Free Models row is left out.
   */
  adeFreeModelIds?: readonly string[];
  /**
   * The ADE Free Models rows are held: they stay listed with a lock and this
   * short line in place of their details, and a pick goes to `ModelPicker`,
   * which decides what it does. Under the GitHub rule (`dimmed: false`) the
   * rows look available and a pick opens the unlock sheet; in a chat that
   * reports to its parent (`dimmed: true`) they look unavailable and a pick
   * only says why.
   */
  adeFreeLock?: AdeFreeRowLock | null;
  /**
   * The chat runs where OpenCode is always there (a new chat on ADE Cloud):
   * never "OpenCode needed", and no probe of the picker's machine for free
   * models.
   */
  openCodeAssumed?: boolean;
};

/** How the ADE Free Models rows are held in the list (`ModelPickerContentProps.adeFreeLock`). */
export type AdeFreeRowLock = { line: string; dimmed: boolean };

const NO_ADE_FREE_MODELS: readonly string[] = [];

export const ModelPickerContent = memo(function ModelPickerContent({
  value,
  openAtValue,
  models,
  isAvailable,
  providerAuthStatus,
  providerRuntimeMissing,
  onSelect,
  onRequestClose,
  onOpenHarnessSettings,
  catalogScopeKey,
  onProviderRailSelect,
  refreshingProvider,
  refreshErrorProvider,
  onOpenSignIn,
  hideSignInFamilies,
  hidePermissionRail = false,
  allowCliOnlyModels = false,
  listsHarnessPresets = true,
  harnessLaunchMode = allowCliOnlyModels ? "cli" : "chat",
  activePresetId = null,
  cursorAvailabilityMode = allowCliOnlyModels ? "cli" : "chat",
  allowRegistryExpansion = true,
  registryFilter,
  unsupportedProviderReason,
  fastMode = false,
  onFastModeChange,
  onFastModeLocked,
  fastTier = null,
  ultrafastEnabled = false,
  effectiveFastTier = null,
  fastModeUnavailableReason = null,
  serviceTierMode = false,
  serviceTier = null,
  onServiceTierChange,
  copilotContextTier = "default",
  onCopilotContextTierChange,
  runtimePin = null,
  adeFreeModelIds = NO_ADE_FREE_MODELS,
  adeFreeLock = null,
  openCodeAssumed = false,
}: ModelPickerContentProps) {
  // hidePermissionRail is currently a forward-compat hook (see prop docs).
  // Reference it so unused-var lint stays quiet, and so future code paths
  // that branch on the flag can drop in here without touching the signature.
  void hidePermissionRail;
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  const { favorites, isFavorite, toggleFavorite } = useModelFavorites();
  const { recents, recordUsage } = useModelRecents();
  const { authOnly, toggleAuthOnly } = useAuthOnlyFilter();
  const hasExternalAuthStatus = Boolean(providerAuthStatus && Object.keys(providerAuthStatus).length > 0);
  const internalAuth = useProviderAuthStatus({
    loadStatus: !hasExternalAuthStatus,
    ...(allowCliOnlyModels ? { allowCliOnlyModels: true } : {}),
    ...(runtimePin ? { runtimePin } : {}),
  });

  const { status: freeModels, refresh: refreshFreeModelsMachine } = useFreeModelsStatus(runtimePin, !openCodeAssumed);
  const recentSet = useMemo(() => new Set(recents), [recents]);
  const favoriteSet = useMemo(() => new Set(favorites), [favorites]);

  const effectiveAuth = useMemo<Partial<Record<ProviderFamily, AuthStatus>>>(() => {
    if (hasExternalAuthStatus) {
      return providerAuthStatus ?? internalAuth.status;
    }
    return internalAuth.status;
  }, [hasExternalAuthStatus, providerAuthStatus, internalAuth.status]);

  // The cheap binary probe answers "is OpenCode installed?" in ms (separate
  // from the slow full getStatus probe). Until that lands we don't render
  // the OpenCode-required empty state — we just show an empty list so we
  // don't make a false "OpenCode needed" claim during the brief unknown
  // window.
  const opencodeBinaryInstalled = internalAuth.opencodeBinaryInstalled;
  const opencodeBinaryKnown = internalAuth.binaryProbed;
  /** The probe answered and OpenCode is not on the machine (never where OpenCode is assumed). */
  const opencodeMissing = !openCodeAssumed && opencodeBinaryKnown && !opencodeBinaryInstalled;
  const isOpencodeRequiredFamily = useCallback(
    (family: ProviderFamily): family is "opencode" | "ollama" | "lmstudio" =>
      family === "opencode" || family === "ollama" || family === "lmstudio",
    [],
  );

  const familyIsReady = useCallback(
    (family: ProviderFamily): boolean => {
      const status = effectiveAuth[family];
      if (status == null) return true;
      return status === "ok" || status === "limited";
    },
    [effectiveAuth],
  );

  // The family's runtime is not installed on the picker's machine, so a
  // sign-in alone cannot make it usable: its rows stay dimmed, as before.
  // A host that passes its own `providerAuthStatus` passes this from the same
  // status, or nothing: then its families read as a missing sign-in.
  const runtimeMissing = hasExternalAuthStatus ? providerRuntimeMissing : internalAuth.runtimeMissing;
  const familyRuntimeMissing = useCallback(
    (family: ProviderFamily): boolean => runtimeMissing?.[family] === true,
    [runtimeMissing],
  );
  // Ready, or only its sign-in is missing: a click selects the model.
  const familySelectable = useCallback(
    (family: ProviderFamily): boolean => familyIsReady(family) || !familyRuntimeMissing(family),
    [familyIsReady, familyRuntimeMissing],
  );

  const matchesCursorAvailabilityMode = useCallback(
    (m: ModelDescriptor): boolean => {
      if (m.family !== "cursor" || cursorAvailabilityMode === "all") return true;
      const availability = m.cursorAvailability;
      if (!availability) return false;
      if (cursorAvailabilityMode === "cli") return availability.cli === true;
      return availability.sdk === true;
    },
    [cursorAvailabilityMode],
  );

  // ADE Free Models are the account's to offer: only the ids it lists here,
  // added when the machine's list lacks them, and none in CLI mode.
  const adeFreeModelIdsKey = adeFreeModelIds.join("\n");
  const withAdeFreeModels = useCallback(
    (list: readonly ModelDescriptor[]): readonly ModelDescriptor[] => {
      const allowed = new Set(adeFreeModelIds);
      const out = list.filter((m) => !isAdeFreeModelId(m.id) || allowed.has(m.id));
      if (allowed.size === 0) return out.length === list.length ? list : out;
      const present = new Set(out.map((m) => m.id));
      for (const id of adeFreeModelIds) {
        if (present.has(id)) continue;
        const descriptor = getModelById(id);
        if (descriptor) out.push(descriptor);
      }
      return out;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the ids, not the array's identity.
    [adeFreeModelIdsKey],
  );

  const expandedModels = useMemo<readonly ModelDescriptor[]>(() => {
    if (!allowRegistryExpansion) return withAdeFreeModels(models);
    const merged = new Map<string, ModelDescriptor>();
    for (const m of models) merged.set(m.id, m);
    for (const m of MODEL_REGISTRY) {
      if (m.deprecated) continue;
      if (registryFilter && !registryFilter(m)) continue;
      if (
        authOnly
        && !(providerAuthEstablishesModelAvailability(m) && familyIsReady(pickerFamilyForModel(m)))
      ) {
        continue;
      }
      if (!merged.has(m.id)) merged.set(m.id, m);
    }
    const runtimeCatalogModels = models.filter(
      (model): model is RuntimeCatalogModelDescriptor =>
        (model as RuntimeCatalogModelDescriptor).catalogAvailable === true,
    );
    return withAdeFreeModels(filterFallbackModelsToRuntimeCatalog([...merged.values()], runtimeCatalogModels));
  }, [allowRegistryExpansion, authOnly, familyIsReady, models, registryFilter, withAdeFreeModels]);

  const providersPresent = useMemo<ProviderFamily[]>(() => {
    // Cursor drops out of the rail on Windows on ARM, where @cursor/sdk has no
    // build — otherwise the rail would offer a provider that can never load.
    // See shared/providerPlatformSupport.ts.
    const families = cursorProviderAvailable()
      ? ALL_PROVIDER_FAMILIES
      : ALL_PROVIDER_FAMILIES.filter((family) => family !== "cursor");
    const set = new Set<ProviderFamily>();
    for (const m of expandedModels) {
      const pickerFamily = pickerFamilyForModel(m);
      if (pickerFamily === "cursor" && !cursorProviderAvailable()) continue;
      set.add(pickerFamily);
    }
    // Always include first-class provider families (Cursor, Droid, ACP CLIs,
    // OpenCode, local runtimes). Their models may not exist until a catalog
    // refresh runs, but the rail entry must still be reachable with
    // "Only models I can use" on.
    for (const family of families) set.add(family);
    // Stabilize rail order so it doesn't flicker as catalog discovery streams in.
    return families.filter((family) => set.has(family))
      .concat([...set].filter((family) => !families.includes(family)));
  }, [expandedModels]);

  // A picker narrowed to the caller's own list shows the Free page only when
  // that list has a free model; the others can always get one.
  const showsFreeEntry = useMemo(
    () => allowRegistryExpansion || expandedModels.some(isFreeModel),
    [allowRegistryExpansion, expandedModels],
  );
  const railEntries = useMemo<RailEntry[]>(() => {
    // Free models come first, so they are the first thing a person sees.
    const out: RailEntry[] = [
      ...(showsFreeEntry ? [{ kind: "free" } as RailEntry] : []),
      ...(listsHarnessPresets ? [{ kind: "harnesses" } as RailEntry] : []),
      { kind: "favorites" },
      { kind: "recents" },
    ];
    for (const family of providersPresent) {
      out.push({ kind: "provider", family, label: providerLabel(family) });
    }
    return out;
  }, [listsHarnessPresets, providersPresent, showsFreeEntry]);

  const initialSelectionRef = useRef<RailSelection | null>(null);
  if (initialSelectionRef.current == null) {
    const activeModel = expandedModels.find((m) => m.id === (value || openAtValue));
    // With nothing signed in, the free models are the ones that work, so
    // the picker opens on them.
    if (freeModels?.nothingSignedIn && showsFreeEntry) {
      initialSelectionRef.current = "free";
    } else if (recents.length > 0) {
      initialSelectionRef.current = "recents";
    } else if (activeModel && isFreeModel(activeModel)) {
      initialSelectionRef.current = "free";
    } else {
      initialSelectionRef.current = activeModel
        ? `provider:${pickerFamilyForModel(activeModel)}`
        : providersPresent[0]
          ? `provider:${providersPresent[0]}`
          : "favorites";
    }
  }
  const [selection, setSelection] = useState<RailSelection>(initialSelectionRef.current);

  // Focus after the first paint, not in a layout effect: focusing forces a
  // style and layout pass, and on mount the popover has not been placed yet,
  // so it ran a second, wasted pass before the panel could appear.
  useEffect(() => {
    const frame = requestAnimationFrame(() => searchRef.current?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(frame);
  }, []);

  // With the AI status not read yet at open, the picker opens on another
  // page. When the first status says nothing is signed in, move to the Free
  // page, unless the person already picked a page.
  const railPickedRef = useRef(false);
  const freeStatusSeenRef = useRef(freeModels != null);
  useEffect(() => {
    if (freeStatusSeenRef.current || freeModels == null) return;
    freeStatusSeenRef.current = true;
    if (railPickedRef.current || !freeModels.nothingSignedIn || !showsFreeEntry) return;
    onProviderRailSelect?.("opencode");
    setSelection("free");
  }, [freeModels, onProviderRailSelect, showsFreeEntry]);

  const handleSelectRail = useCallback((next: RailSelection) => {
    railPickedRef.current = true;
    // Free models come from OpenCode's catalog, so the Free page refreshes it.
    // Skip catalog refresh for provider rails that are unsupported on this picker.
    const family = railSelectionCatalogFamily(next);
    const railFamily = railSelectionFamily(next);
    const isUnsupportedRail = railFamily != null && unsupportedProviderReason?.(railFamily) != null;
    if (family && !isUnsupportedRail) onProviderRailSelect?.(family);
    setSelection(next);
    searchRef.current?.focus({ preventScroll: true });
  }, [onProviderRailSelect, unsupportedProviderReason]);

  // authOnly ("Only models I can use") hides models whose family isn't ready;
  // when off, all models are shown (a signed-out one is tagged "Not signed in").
  const filterAvailable = useCallback(
    (m: ModelDescriptor): boolean => {
      // Models for opencode/ollama/lmstudio require the OpenCode CLI runtime.
      // When the cheap binary check has completed AND OpenCode isn't installed,
      // hide them so the panes surface the "OpenCode needed" empty state.
      // While the probe is still in-flight (binaryKnown === false) we don't
      // hide anything — the alternative would flash "OpenCode needed" briefly
      // for users who do have it.
      if (opencodeMissing && isOpencodeRequiredFamily(pickerFamilyForModel(m))) {
        return false;
      }
      if (!matchesCursorAvailabilityMode(m)) return false;
      // A free model needs no sign-in, so "Only models I can use" keeps it.
      if (!authOnly || isFreeModel(m)) return true;
      if (modelRequiresConfiguration(m)) return false;
      // Prefer auth-derived gate; fall back to caller-provided `isAvailable` if no auth signal exists.
      if (Object.keys(effectiveAuth).length > 0) {
        return familyIsReady(pickerFamilyForModel(m));
      }
      return isAvailable(m.id);
    },
    [authOnly, effectiveAuth, familyIsReady, isAvailable, isOpencodeRequiredFamily, matchesCursorAvailabilityMode, opencodeMissing],
  );

  const searchActive = query.trim().length > 0;
  const harnessesActive = listsHarnessPresets && selection === "harnesses";
  // Search covers the model catalog only. Saved custom providers that match
  // are named beside the count, one click from their own tab.
  const { presets: harnessPresets } = useHarnessPresets();
  const matchingCustomCount = useMemo(
    () => (listsHarnessPresets && searchActive && !harnessesActive
      ? harnessPresets.filter((preset) => harnessPresetMatchesQuery(preset, query)).length
      : 0),
    [harnessPresets, harnessesActive, listsHarnessPresets, query, searchActive],
  );

  // The Custom tab searches its own lists (saved providers and what the Run-in
  // harness can reach): the box in front of you filters the list you are
  // looking at, which is the only behaviour that does not require explaining.
  const handleCustomSelect = useCallback(
    (modelId: string, presetId: string | undefined) => {
      onSelect(modelId, presetId ? { fastMode: false, presetId } : { fastMode: false });
    },
    [onSelect],
  );

  const toSearchItem = useCallback(
    (m: ModelDescriptor) => ({
      name: m.displayName,
      shortName: m.shortId,
      // "free" finds every free model from any page.
      aliases: isFreeModel(m) ? [...(m.aliases ?? []), "free"] : m.aliases,
      subProvider: subProviderLabel(m) ?? undefined,
      family: pickerFamilyForModel(m),
      providerDisplayName: providerLabel(pickerFamilyForModel(m)),
      isFavorite: favoriteSet.has(m.id),
    }),
    [favoriteSet],
  );

  const candidateModels = useMemo<ModelDescriptor[]>(() => {
    let pool: ModelDescriptor[] = [];
    if (harnessesActive) return pool;
    if (searchActive) {
      pool = expandedModels.filter(filterAvailable);
    } else if (selection === "favorites") {
      pool = expandedModels.filter((m) => favoriteSet.has(m.id)).filter(filterAvailable);
    } else if (selection === "recents") {
      const order = new Map(recents.map((id, i) => [id, i] as const));
      pool = expandedModels
        .filter((m) => recentSet.has(m.id))
        .filter(filterAvailable)
        .sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
      return pool;
    } else if (selection === "free") {
      // Free models need no sign-in, so "Only models I can use" never hides
      // them; only a missing OpenCode does.
      pool = opencodeMissing ? [] : expandedModels.filter(isFreeModel);
    } else {
      const family = railSelectionFamily(selection);
      pool = expandedModels.filter((m) => pickerFamilyForModel(m) === family).filter(filterAvailable);
    }

    if (searchActive) {
      const scored: Array<{ model: ModelDescriptor; score: number }> = [];
      for (const m of pool) {
        const score = scoreModelPickerSearch(toSearchItem(m), query);
        if (score === null) continue;
        scored.push({ model: m, score });
      }
      scored.sort((a, b) => a.score - b.score);
      return scored.map((entry) => entry.model);
    }

    const sorted = sortModelItems(
      pool.map((m) => ({ modelId: m.id, _model: m })),
      { favoriteModelIds: favoriteSet, groupFavorites: true },
    );
    return sorted.map((entry) => entry._model);
  }, [
    harnessesActive,
    searchActive,
    selection,
    expandedModels,
    filterAvailable,
    favoriteSet,
    recentSet,
    recents,
    query,
    toSearchItem,
    opencodeMissing,
  ]);

  const activeProviderFamily = searchActive ? null : railSelectionFamily(selection);
  const freeActive = !searchActive && selection === "free";
  // The family whose catalog the open page shows: the provider page's own,
  // or OpenCode's for the Free page.
  const activeCatalogFamily = searchActive ? null : railSelectionCatalogFamily(selection);

  const activeUnsupportedReason = !searchActive && activeProviderFamily
    ? unsupportedProviderReason?.(activeProviderFamily) ?? null
    : null;
  // A fresh picker can open directly on a provider selected by the persisted
  // draft model. Refresh that provider once on mount so the first list is based
  // on the current ACP verdict, not yesterday's curated fallback rows.
  const initialProviderRefreshRequestedRef = useRef(false);
  useEffect(() => {
    if (initialProviderRefreshRequestedRef.current) return;
    initialProviderRefreshRequestedRef.current = true;
    if (activeCatalogFamily && !activeUnsupportedReason) onProviderRailSelect?.(activeCatalogFamily);
  }, [activeCatalogFamily, activeUnsupportedReason, onProviderRailSelect]);
  const activeRefreshProvider = activeCatalogFamily ? refreshProviderForFamily(activeCatalogFamily) : null;
  const activeProviderRefreshing = activeRefreshProvider != null && refreshingProvider === activeRefreshProvider;
  const activeProviderRefreshFailed = activeRefreshProvider != null && refreshErrorProvider === activeRefreshProvider;
  // A provider page whose list the host reads at run time offers Refresh: the
  // person can ask for it again (after a sign-in, a new plan) instead of
  // waiting for the cache to age out.
  const showProviderRefresh = !harnessesActive && !freeActive && !activeUnsupportedReason && activeRefreshProvider != null;

  // However the picker learns OpenCode arrived (its own download, a status
  // re-read, the chat pane's), the catalog it read without OpenCode is stale:
  // reload OpenCode's models once, past the freshness check.
  // A Free or OpenCode page that read its catalog before the probe answered
  // counts as "read without OpenCode" too.
  const opencodeWasMissingRef = useRef(opencodeMissing || (!opencodeBinaryKnown && activeCatalogFamily === "opencode"));
  useEffect(() => {
    if (opencodeMissing) {
      opencodeWasMissingRef.current = true;
      return;
    }
    if (!opencodeBinaryInstalled || !opencodeWasMissingRef.current) return;
    opencodeWasMissingRef.current = false;
    onProviderRailSelect?.("opencode", { force: true });
  }, [onProviderRailSelect, opencodeBinaryInstalled, opencodeMissing]);

  const providerTabs = useMemo(() => {
    if (freeActive) {
      // One tab per source of free models; one source draws no tabs.
      const bySource = new Map<string, { key: string; label: string; models: ModelDescriptor[]; hasAvailable: boolean }>();
      for (const model of candidateModels) {
        const source = freeModelEntry(model)?.source;
        if (!source) continue;
        const key = `free:${source}`;
        const existing = bySource.get(key);
        if (existing) existing.models.push(model);
        else bySource.set(key, { key, label: freeModelSourceLabel(source), models: [model], hasAvailable: true });
      }
      // DAEX Free Models lead (and so open selected) whenever the account
      // offers them; otherwise their tab is absent and the order is unchanged.
      const adeFreeKey = `free:${ADE_FREE_MODELS_SOURCE_ID}`;
      return [...bySource.values()].sort((a, b) => Number(b.key === adeFreeKey) - Number(a.key === adeFreeKey));
    }
    if (!activeProviderFamily) return [];
    const byKey = new Map<string, { key: string; label: string; models: ModelDescriptor[]; hasAvailable: boolean }>();
    for (const model of candidateModels) {
      const key = subProviderKey(model);
      const label = subProviderLabel(model) || providerLabel(activeProviderFamily);
      const existing = byKey.get(key);
      if (existing) {
        existing.models.push(model);
        existing.hasAvailable = existing.hasAvailable || isAvailable(model.id);
      } else {
        byKey.set(key, { key, label, models: [model], hasAvailable: isAvailable(model.id) });
      }
    }
    return [...byKey.values()];
  }, [activeProviderFamily, candidateModels, freeActive, isAvailable]);

  const [activeProviderTabKey, setActiveProviderTabKey] = useState<string | null>(null);
  useEffect(() => {
    if (providerTabs.length <= 1) {
      setActiveProviderTabKey(null);
      return;
    }
    setActiveProviderTabKey((current) => {
      if (current && providerTabs.some((tab) => tab.key === current)) return current;
      const activeModel = expandedModels.find((model) => model.id === (value || openAtValue));
      const activeKey = activeModel && activeProviderFamily === pickerFamilyForModel(activeModel)
        ? subProviderKey(activeModel)
        : null;
      if (activeKey && providerTabs.some((tab) => tab.key === activeKey)) return activeKey;
      return providerTabs.find((tab) => tab.hasAvailable)?.key ?? providerTabs[0]?.key ?? null;
    });
  }, [activeProviderFamily, expandedModels, openAtValue, providerTabs, value]);

  const visibleModels = useMemo<ModelDescriptor[]>(() => {
    if (providerTabs.length <= 1 || !activeProviderTabKey) return candidateModels;
    return providerTabs.find((tab) => tab.key === activeProviderTabKey)?.models ?? candidateModels;
  }, [activeProviderTabKey, candidateModels, providerTabs]);

  const [focusedIndex, setFocusedIndex] = useState(0);
  const focusRowOnNextRenderRef = useRef(false);
  useEffect(() => {
    setFocusedIndex(0);
  }, [activeProviderTabKey, selection, query]);

  const flatVisibleIds = useMemo(
    () => visibleModels.map((m) => m.id),
    [visibleModels],
  );

  const getVirtualModelKey = useCallback(
    (index: number) => visibleModels[index]?.id ?? index,
    [visibleModels],
  );
  const modelListVirtualizer = useVirtualizer({
    count: visibleModels.length,
    getScrollElement: () => listRef.current,
    estimateSize: () => MODEL_ROW_HEIGHT,
    getItemKey: getVirtualModelKey,
    // The list shows about seven rows. Every rendered row is restyled each
    // time the popover is positioned as it opens, so keep the margin small.
    overscan: 4,
  });
  const virtualRows = modelListVirtualizer.getVirtualItems();
  const renderedVirtualRows = virtualRows.length > 0 || visibleModels.length === 0
    ? virtualRows
    // Before the scroller has a height: one screen of rows, not a long list
    // that is thrown away a frame later.
    : visibleModels.slice(0, 10).map((_, index) => ({
        key: getVirtualModelKey(index),
        index,
        start: index * MODEL_ROW_HEIGHT,
      }));
  const virtualListHeight = Math.max(
    modelListVirtualizer.getTotalSize(),
    visibleModels.length * MODEL_ROW_HEIGHT,
  );
  useEffect(() => {
    modelListVirtualizer.scrollToIndex(0, { align: "start" });
  }, [activeProviderTabKey, modelListVirtualizer, selection, query]);

  useLayoutEffect(() => {
    if (!focusRowOnNextRenderRef.current) return;
    const model = visibleModels[focusedIndex];
    if (!model) {
      focusRowOnNextRenderRef.current = false;
      return;
    }
    const row = listRef.current?.querySelector<HTMLElement>(
      // An attribute selector: an encoded id ("%2F") is not a valid `#id`.
      `[id="model-picker-row-${encodeURIComponent(model.id)}"]`,
    );
    if (!row) {
      focusRowOnNextRenderRef.current = false;
      return;
    }
    row.focus();
    focusRowOnNextRenderRef.current = false;
  }, [focusedIndex, renderedVirtualRows, visibleModels]);

  // The provider family is signed out on this picker's machine, and its
  // runtime is there. Only this reason leaves a model selectable: the row says
  // "Not signed in" and a run with it fails with the usual sign-in message
  // until the person signs in.
  const modelNeedsSignIn = useCallback(
    (m: ModelDescriptor): boolean => {
      // A free model needs no account (`shared/freeModels.ts`).
      if (isFreeModel(m)) return false;
      if (Object.keys(effectiveAuth).length === 0) return false;
      const family = pickerFamilyForModel(m);
      return !familyIsReady(family) && !familyRuntimeMissing(family);
    },
    [effectiveAuth, familyIsReady, familyRuntimeMissing],
  );

  // Selectable. False only for reasons other than a missing sign-in: the model
  // needs configuration, the Cursor mode excludes it, its runtime is not
  // installed, or the caller's own list does not offer it on a signed-in
  // provider. Those rows stay dimmed.
  const isAvailableForUse = useCallback(
    (m: ModelDescriptor): boolean => {
      // A free model needs only OpenCode on the machine, no sign-in.
      if (isFreeModel(m)) return !opencodeMissing;
      if (!matchesCursorAvailabilityMode(m)) return false;
      // A configuration-gated model is never directly selectable — the row
      // dims and its click routes to the connect affordance instead. This
      // overrides the family-ready shortcut below, which would otherwise mark
      // a gated Claude/Codex/Droid model available just because its provider
      // family is authed.
      if (modelRequiresConfiguration(m)) return false;
      if (cursorAvailabilityMode === "cli" && pickerFamilyForModel(m) === "cursor" && m.cursorAvailability?.cli === true) {
        return Object.keys(effectiveAuth).length > 0 ? familySelectable("cursor") : true;
      }
      if (Object.keys(effectiveAuth).length > 0) {
        const family = pickerFamilyForModel(m);
        if (providerAuthEstablishesModelAvailability(m)) return familySelectable(family);
        // A signed-out family lists none of its models, so the caller's list
        // saying no is the sign-in, not another reason.
        if (!familyIsReady(family)) return familySelectable(family);
        return isAvailable(m.id);
      }
      return isAvailable(m.id);
    },
    [cursorAvailabilityMode, effectiveAuth, familyIsReady, familySelectable, isAvailable, matchesCursorAvailabilityMode, opencodeMissing],
  );

  // One row with a Sign in button makes every row keep its column, so the
  // capability and speed columns line up down the list.
  const listReservesSignIn = useMemo(
    () => Boolean(onOpenSignIn) && visibleModels.some((m) =>
      (!isAvailableForUse(m) || modelNeedsSignIn(m))
      && !hideSignInFamilies?.includes(pickerFamilyForModel(m))),
    [hideSignInFamilies, isAvailableForUse, modelNeedsSignIn, onOpenSignIn, visibleModels],
  );

  const handleRowSelect = useCallback(
    (modelId: string) => {
      recordUsage(modelId);
      // A row a stored key makes reachable hands its credential back with the
      // model id. Without it the launch would find the model but not the
      // endpoint it is served from.
      const credentialId = expandedModels
        .find((entry) => entry.id === modelId)?.credentialId?.trim();
      onSelect(modelId, credentialId ? { fastMode: false, credentialId } : undefined);
    },
    [expandedModels, onSelect, recordUsage],
  );

  /**
   * Arrow keys on the harnesses tab.
   *
   * The model list's arrow handling walks `visibleModels`, which is empty here
   * — so before this the tab answered nothing at all to ArrowUp/ArrowDown and
   * a preset could only be reached by tabbing past every control above it.
   * Roving focus over the rendered rows keeps the keyboard contract the same
   * on both tabs; Enter is then the button's own activation, and
   * ArrowRight/ArrowLeft open and close the details the row hides.
   */
  const handleHarnessListKeyDown = useCallback(
    (event: React.KeyboardEvent): boolean => {
      const container = listRef.current;
      if (!container) return false;
      const rows = Array.from(
        container.querySelectorAll<HTMLButtonElement>(
          "[data-harness-preset-select]:not([aria-disabled='true']), [data-reachable-select]:not(:disabled)",
        ),
      );
      if (rows.length === 0) return false;
      const active = document.activeElement as HTMLElement | null;
      const current = rows.findIndex((row) => row === active || row.contains(active));
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const next = event.key === "ArrowDown"
          ? Math.min(current + 1, rows.length - 1)
          : current <= 0 ? 0 : current - 1;
        rows[next]?.focus();
        return true;
      }
      if (event.key === "Home" || event.key === "End") {
        event.preventDefault();
        (event.key === "Home" ? rows[0] : rows[rows.length - 1])?.focus();
        return true;
      }
      if ((event.key === "ArrowRight" || event.key === "ArrowLeft") && current >= 0) {
        const presetId = rows[current]?.getAttribute("data-harness-preset-select");
        const toggle = presetId
          ? container.querySelector<HTMLButtonElement>(`[data-harness-preset-expand="${presetId}"]`)
          : null;
        if (!toggle) return false;
        const expanded = toggle.getAttribute("aria-expanded") === "true";
        if (expanded === (event.key === "ArrowRight")) return true;
        event.preventDefault();
        toggle.click();
        return true;
      }
      return false;
    },
    [],
  );

  const handleListKeyDown = useCallback(
    (event: React.KeyboardEvent) => {
      if (isImeComposing(event)) return;
      if (event.key === "Escape") {
        event.preventDefault();
        onRequestClose();
        return;
      }
      if (harnessesActive) {
        if (handleHarnessListKeyDown(event)) return;
        // Enter on a focused Custom row is that button's own activation; the
        // model list's Enter handling below would swallow it.
        if (event.key === "Enter") return;
      }
      if (event.key === "ArrowDown") {
        event.preventDefault();
        focusRowOnNextRenderRef.current = true;
        setFocusedIndex((i) => {
          const next = Math.min(i + 1, Math.max(0, flatVisibleIds.length - 1));
          modelListVirtualizer.scrollToIndex(next, { align: "auto" });
          return next;
        });
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        focusRowOnNextRenderRef.current = true;
        setFocusedIndex((i) => {
          const next = Math.max(0, i - 1);
          modelListVirtualizer.scrollToIndex(next, { align: "auto" });
          return next;
        });
        return;
      }
      // Enter on a button (an empty page's "Get free models", a row's star)
      // is that button's own activation.
      if (event.key === "Enter" && event.target instanceof HTMLElement && event.target.closest("button, a[href]")) return;
      if (event.key === "Enter") {
        event.preventDefault();
        const target = visibleModels[focusedIndex];
        if (!target) return;
        if (!isAvailableForUse(target)) {
          const family = pickerFamilyForModel(target);
          if (!hideSignInFamilies?.includes(family)) onOpenSignIn?.(family, target.authTypes);
          return;
        }
        handleRowSelect(target.id);
      }
    },
    [
      flatVisibleIds,
      focusedIndex,
      handleRowSelect,
      isAvailableForUse,
      modelListVirtualizer,
      onOpenSignIn,
      hideSignInFamilies,
      onRequestClose,
      visibleModels,
      harnessesActive,
      handleHarnessListKeyDown,
    ],
  );

  const handleProviderTabKeyDown = useCallback((event: KeyboardEvent<HTMLButtonElement>) => {
    if (!(event.key === "ArrowLeft" || event.key === "ArrowRight" || event.key === "Home" || event.key === "End")) return;
    event.preventDefault();
    event.stopPropagation();
    const tabs = Array.from(
      event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>("[data-model-picker-provider-tab]") ?? [],
    );
    const currentIndex = tabs.indexOf(event.currentTarget);
    if (currentIndex < 0 || tabs.length === 0) return;
    const nextIndex = event.key === "Home"
      ? 0
      : event.key === "End"
        ? tabs.length - 1
        : Math.min(
            Math.max(0, currentIndex + (event.key === "ArrowRight" ? 1 : -1)),
            tabs.length - 1,
          );
    const next = providerTabs[nextIndex];
    if (!next) return;
    setActiveProviderTabKey(next.key);
    tabs[nextIndex]?.focus();
  }, [providerTabs]);

  /**
   * One press on a non-selected row's chip means "use this model, fast" — it
   * commits the selection and turns fast on. On the selected row it is a plain
   * toggle that leaves both the selection and the open popover alone. On a
   * locked account a press that would turn Fast on calls `onFastModeLocked`
   * instead, after the sign-in check and before anything is selected.
   */
  const handleFastChipChange = useCallback(
    (modelId: string, next: boolean, tier?: FastTier) => {
      const model = expandedModels.find((m) => m.id === modelId);
      if (!model || !modelSupportsFastMode(model)) return;
      if (modelId === value && !onFastModeLocked) {
        // Fast-only callers keep the one-argument call they always got.
        if (next && tier === "ultrafast") onFastModeChange?.(true, "ultrafast");
        else onFastModeChange?.(next);
        return;
      }
      if (!isAvailableForUse(model)) {
        const family = pickerFamilyForModel(model);
        if (!hideSignInFamilies?.includes(family)) onOpenSignIn?.(family, model.authTypes);
        return;
      }
      if (onFastModeLocked) {
        if (next) onFastModeLocked();
        return;
      }
      recordUsage(modelId);
      // Model + service tier are one selection. Emitting a single change keeps
      // controlled consumers from rebuilding two patches from the same render.
      onSelect(modelId, { fastMode: true });
    },
    [expandedModels, hideSignInFamilies, isAvailableForUse, onFastModeChange, onFastModeLocked, onOpenSignIn, onSelect, recordUsage, value],
  );

  /**
   * Same rule as the fast chip: on the selected row the context chip toggles
   * the tier; on any other row it picks that model with the tier it shows next.
   */
  const handleCopilotContextTierChange = useCallback(
    (modelId: string, next: "default" | "long_context") => {
      const model = expandedModels.find((m) => m.id === modelId);
      if (!model) return;
      if (modelId === value) {
        onCopilotContextTierChange?.(modelId, next);
        return;
      }
      if (!isAvailableForUse(model)) {
        const family = pickerFamilyForModel(model);
        if (!hideSignInFamilies?.includes(family)) onOpenSignIn?.(family, model.authTypes);
        return;
      }
      recordUsage(modelId);
      onSelect(modelId, { fastMode: false, copilotContextTier: next });
    },
    [expandedModels, hideSignInFamilies, isAvailableForUse, onCopilotContextTierChange, onOpenSignIn, onSelect, recordUsage, value],
  );

  const handleServiceTierChange = useCallback(
    (modelId: string, next: CursorCloudServiceTier | null) => {
      const model = expandedModels.find((entry) => entry.id === modelId);
      if (!model) return;
      if (next === "fast" && !modelSupportsServiceTier(model, "fast")) return;
      if (next === "standard" && !modelSupportsServiceTier(model, "standard")) return;
      if (!isAvailableForUse(model)) {
        const family = pickerFamilyForModel(model);
        if (!hideSignInFamilies?.includes(family)) onOpenSignIn?.(family, model.authTypes);
        return;
      }
      if (next === "fast" && onFastModeLocked) {
        onFastModeLocked();
        return;
      }
      recordUsage(modelId);
      if (modelId === value) {
        onServiceTierChange?.(modelId, next);
      } else {
        onSelect(modelId, { fastMode: next === "fast", serviceTier: next });
      }
    },
    [expandedModels, hideSignInFamilies, isAvailableForUse, onFastModeLocked, onOpenSignIn, onSelect, onServiceTierChange, recordUsage, value],
  );

  const handleCopyId = useCallback((modelId: string) => {
    try {
      void navigator.clipboard.writeText(modelId).catch(() => {
        // ignore clipboard failures
      });
    } catch {
      // ignore clipboard failures
    }
  }, []);

  // Row handlers that keep their identity across renders, so a focus move or
  // a parent render does not hand every visible ModelListRow a new closure and
  // defeat its memo: an arrow key re-renders only the old and new focused rows.
  const rowSelect = useLatestCallback(handleRowSelect);
  const rowFastChipChange = useLatestCallback(handleFastChipChange);
  const rowServiceTierChange = useLatestCallback(handleServiceTierChange);
  const rowCopilotContextTierChange = useLatestCallback(handleCopilotContextTierChange);
  const rowFocus = useCallback((index: number) => setFocusedIndex(index), []);
  const openSignIn = useLatestCallback(onOpenSignIn);
  const rowSignIn = useCallback(
    (model: ModelDescriptor) => openSignIn?.(pickerFamilyForModel(model), model.authTypes),
    [openSignIn],
  );

  // The row the list scrolls to: the selection, else where the list opens.
  const activeModel = useMemo(
    () => expandedModels.find((m) => m.id === (value || openAtValue)) ?? null,
    [expandedModels, openAtValue, value],
  );

  const isEmpty = visibleModels.length === 0;

  // Inside a provider's rail its own name is the panel title, so a row whose
  // family is that provider drops it. A row from another maker routed through
  // the rail (an OpenAI model in Pi) keeps its maker. Search, Favorites and
  // Recents mix providers and keep it everywhere.
  const providerScopedList = !searchActive && selection.startsWith("provider:");

  // The raised list panel names what it shows, so the rail's icon-only tabs
  // never leave you guessing which provider you are looking at.
  const panelLabel = searchActive && !harnessesActive
    ? `${visibleModels.length} ${visibleModels.length === 1 ? "result" : "results"}`
    : railSelectionLabel(selection);

  // Show the setup banner only when the active provider rail is unauthed AND
  // the caller has wired a sign-in handler. Auth status of `undefined` (no
  // signal yet) is treated as "not unauthed" so the banner doesn't flash
  // before status loads.
  //
  // Suppress the per-provider banner for opencode/ollama/lmstudio when the
  // OpenCode binary itself is missing — those families render a unified
  // "OpenCode needed" empty state instead.
  const activeFamilyNeedsOpencode =
    activeProviderFamily != null
    && isOpencodeRequiredFamily(activeProviderFamily)
    && opencodeMissing;
  const showSetupBanner =
    activeProviderFamily != null
    && !activeUnsupportedReason
    && onOpenSignIn != null
    && effectiveAuth[activeProviderFamily] === "unauthed"
    && !hideSignInFamilies?.includes(activeProviderFamily)
    && !activeFamilyNeedsOpencode
    && !activeProviderRefreshFailed
    && !activeProviderRefreshing;
  const setupBanner = showSetupBanner && activeProviderFamily
    ? <ProviderSetupBanner family={activeProviderFamily} onOpenSignIn={onOpenSignIn} />
    : null;

  // A provider that is not ready may only lack its downloaded agent on the
  // picker's machine (a sign-in made after launch): the banner says so, with
  // the download, before any sign-in prompt. Not mounted for a ready provider.
  const showToolGateBanner =
    activeProviderFamily != null
    && !activeUnsupportedReason
    && !isEmpty
    && !familyIsReady(activeProviderFamily)
    && familyToolProvider(activeProviderFamily, { cli: allowCliOnlyModels }) != null
    && !activeProviderRefreshFailed
    && !activeProviderRefreshing;
  // The agent landed on the machine: read its status and this page's models again.
  const handleProviderToolReady = useCallback(() => {
    void refreshFreeModelsMachine();
    if (activeCatalogFamily && onProviderRailSelect) onProviderRailSelect(activeCatalogFamily, { force: true });
  }, [activeCatalogFamily, onProviderRailSelect, refreshFreeModelsMachine]);

  // Which providers are spreading new chats across their accounts. Read once
  // per mount; the setting only changes from Settings, which is not open at the
  // same time as the picker.
  const smartBalanceProviders = useSmartBalanceProviders();
  const smartBalanceFamily = activeProviderFamily ? SMART_BALANCE_FAMILIES[activeProviderFamily] : undefined;
  const smartBalanceNote =
    smartBalanceFamily && smartBalanceProviders.has(smartBalanceFamily.provider)
      ? `Smart balance is on for ${smartBalanceFamily.label}`
      : null;

  // Sticky "Currently using" detection — show when active row is not in the visible window.
  const activeRowVisibleRef = useRef(true);
  const [activeOutOfView, setActiveOutOfView] = useState(false);
  useEffect(() => {
    if (!activeModel) return;
    if (!flatVisibleIds.includes(activeModel.id)) {
      setActiveOutOfView(false);
      return;
    }
    const container = listRef.current;
    if (!container) return;
    const targetEl = container.querySelector<HTMLElement>(
      `[data-model-id="${cssEscape(activeModel.id)}"]`,
    );
    if (!targetEl) {
      setActiveOutOfView(true);
      return;
    }
    if (typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          activeRowVisibleRef.current = entry.isIntersecting;
          setActiveOutOfView(!entry.isIntersecting);
        }
      },
      { root: container, threshold: 0.1 },
    );
    observer.observe(targetEl);
    return () => observer.disconnect();
  }, [activeModel, flatVisibleIds]);

  return (
    <div
      data-model-picker-content="true"
      className={cn(
        // Capped to the room Radix measured beside the trigger, so a short
        // window (a laptop browser tab) shrinks the body instead of running it
        // off the bottom of the viewport. Outside a popover the variable is
        // unset and the viewport is the cap.
        "flex max-h-[var(--radix-popover-content-available-height,100vh)] w-[460px] max-w-[calc(100vw-32px)] flex-col overflow-hidden",
        POPOVER_SURFACE_CLASS,
      )}
      onKeyDown={handleListKeyDown}
    >
      {/* The rail and the search bar share one recessed L; the list sits on a
          raised panel cut into it, so the eye lands on the models first. */}
      <div className="flex h-[400px] min-h-[160px] shrink bg-black/[0.2]">
        <ModelPickerRail
          entries={railEntries}
          selected={selection}
          onSelect={handleSelectRail}
          providerAuthStatus={effectiveAuth}
        />
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex h-11 shrink-0 items-center gap-2 pl-2 pr-2.5">
            <MagnifyingGlass size={14} className="shrink-0 text-muted-fg/60" />
            <input
              ref={searchRef}
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={harnessesActive ? "Search custom..." : "Search models..."}
              aria-label={harnessesActive ? "Search custom setups" : "Search models"}
              className={cn(
                "min-w-0 flex-1 bg-transparent text-[13px] leading-tight tracking-tight",
                // The field is auto-focused on open, which is right — you opened
                // it to search. The focus *ring* is the part that reads as an
                // error box around the whole row, so suppress the shadow-based
                // ring too; `outline-none` alone does not cover it.
                "text-fg placeholder:text-muted-fg/45 outline-none focus:outline-none focus-visible:outline-none",
                "shadow-none focus:shadow-none focus-visible:shadow-none focus:ring-0 focus-visible:ring-0",
                // The global `input:focus` rule paints an accent border and ring
                // and out-specifies utilities; this field sits in a bar that is
                // already the focus affordance.
                "border-0 focus:border-transparent! focus:shadow-none! transition-none!",
              )}
            />
            {/* The harnesses tab lists saved presets, not the model catalog, so
                the catalog's auth filter has nothing to act on there. Leaving a
                live switch that changes nothing is the kind of dead control
                that makes a user doubt the rest of the panel. */}
            {harnessesActive ? null : (
            <button
              type="button"
              role="switch"
              aria-checked={authOnly}
              data-model-picker-auth-toggle="true"
              title={
                authOnly
                  ? "Showing only models you are signed in to. Click to show every model."
                  : "Showing every model, including ones you are not signed in to. Click to hide those."
              }
              onClick={toggleAuthOnly}
              className={cn(
                "inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full border px-2 text-[10px] font-medium leading-none transition-colors",
                authOnly
                  ? "border-violet-400/30 bg-violet-500/[0.10] text-violet-100"
                  : "border-fg/[0.08] bg-fg/[0.02] text-muted-fg/70 hover:border-fg/[0.12] hover:text-fg/85",
              )}
            >
              <span
                aria-hidden
                className={cn(
                  "relative inline-block h-3 w-5 rounded-full transition-colors",
                  authOnly ? "bg-violet-400/70" : "bg-fg/[0.10]",
                )}
              >
                <span
                  className={cn(
                    "absolute top-[1px] inline-block h-2.5 w-2.5 rounded-full bg-fg shadow-sm transition-all duration-150",
                    authOnly ? "left-[9px]" : "left-[2px]",
                  )}
                />
              </span>
              <span>Only models I can use</span>
            </button>
            )}
          </div>

          <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-tl-xl bg-(color:--work-popover-bg) shadow-[inset_1px_1px_0_rgba(255,255,255,0.05)]">
          <div
            className="flex shrink-0 items-center px-3.5 pb-1 pt-2.5 font-mono text-[10.5px] leading-none text-muted-fg/60"
            data-model-picker-panel-label="true"
          >
            <span className="truncate">{panelLabel}</span>
            {matchingCustomCount > 0 ? (
              <button
                type="button"
                data-model-picker-custom-matches="true"
                onClick={() => handleSelectRail("harnesses")}
                className="ml-2 shrink-0 rounded px-1 text-violet-300/85 hover:bg-violet-500/[0.10] hover:text-violet-200"
              >
                {matchingCustomCount === 1 ? "1 custom provider matches" : `${matchingCustomCount} custom providers match`}
              </button>
            ) : null}
            {showProviderRefresh && activeCatalogFamily && activeRefreshProvider && onProviderRailSelect ? (
              <button
                type="button"
                data-model-picker-refresh="true"
                disabled={activeProviderRefreshing}
                onClick={() => onProviderRailSelect(activeCatalogFamily, { force: true })}
                title={`Ask ${refreshProviderLabel(activeRefreshProvider)} for its models again`}
                className="ml-auto inline-flex shrink-0 items-center gap-1 rounded px-1 py-0.5 text-muted-fg/60 hover:bg-fg/[0.06] hover:text-fg/85 disabled:cursor-default disabled:hover:bg-transparent"
              >
                <ArrowClockwise size={10} weight="bold" className={activeProviderRefreshing ? "animate-spin" : undefined} />
                <span>{activeProviderRefreshing ? "Refreshing" : "Refresh"}</span>
              </button>
            ) : null}
          </div>

	          {providerTabs.length > 1 ? (
	            <div
              role="group"
              aria-label={freeActive ? "Free model sources" : activeProviderFamily === "pi" ? "Pi providers" : "Provider sources"}
	              className="flex shrink-0 gap-1 overflow-x-auto px-3 pb-1.5 pt-1 [scrollbar-width:none]"
	            >
	              {providerTabs.map((tab) => {
	                const active = tab.key === activeProviderTabKey;
                return (
                  <button
                    key={tab.key}
                    type="button"
                    data-model-picker-provider-tab="true"
                    aria-pressed={active}
                    tabIndex={active ? 0 : -1}
                    className={cn(
                      "inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full border pl-2 pr-2.5 text-[10px] font-medium leading-none transition-colors",
                      active
                        ? "border-violet-400/30 bg-violet-500/[0.10] text-violet-100"
                        : "border-fg/[0.07] bg-fg/[0.02] text-muted-fg/65 hover:border-fg/[0.12] hover:text-fg/85",
                    )}
                    onClick={() => setActiveProviderTabKey(tab.key)}
                    onKeyDown={handleProviderTabKeyDown}
                  >
                    <ProviderTabLogo tabKey={tab.key} model={tab.models[0]} />
                    {tab.label}
                  </button>
                );
              })}
            </div>
          ) : null}

          {/* One muted line, and nothing else: the picker still lists every
              model and still honours an explicit pick. This only says which
              account a new chat would start on. */}
          {smartBalanceNote ? (
            <div className="shrink-0 px-3.5 pb-1 text-[10px] leading-tight text-muted-fg/60">
              {smartBalanceNote}
            </div>
          ) : null}

	          <div
	            ref={listRef}
	            id="model-picker-model-list"
            role="listbox"
	            aria-label={harnessesActive ? "Custom" : "Models"}
	            aria-busy={activeProviderRefreshing || undefined}
	            className="relative min-h-0 flex-1 overflow-y-auto overscroll-contain px-1.5 pb-1.5 [scrollbar-width:thin]"
	          >

	            {harnessesActive ? (
              <CustomPickerPane
                query={query}
                value={value}
                activePresetId={activePresetId}
                mode={harnessLaunchMode}
                {...(catalogScopeKey ? { catalogScopeKey } : {})}
                onSelect={handleCustomSelect}
                {...(onOpenHarnessSettings ? { onOpenHarnessSettings } : {})}
              />
            ) : (
              <>
	            {activeOutOfView && activeModel ? (
              <div
                className={cn(
                  "sticky top-0 z-[5] mx-0.5 mb-1 rounded-lg border border-fg/[0.08] bg-(color:--work-popover-bg) px-2.5 py-1 shadow-[0_4px_12px_rgba(0,0,0,0.25)]",
                  "text-[10px] font-medium text-fg/85 backdrop-blur",
                )}
              >
                <span className="text-muted-fg/55">Currently using: </span>
                <span className="font-semibold">{activeModel.displayName}</span>
              </div>
            ) : null}

            {showToolGateBanner && activeProviderFamily ? (
              <ProviderToolGate
                // One instance per provider and machine: its read belongs to them.
                key={`${activeProviderFamily}:${runtimePin?.key ?? "tab"}`}
                family={activeProviderFamily}
                cli={allowCliOnlyModels}
                runtimePin={runtimePin}
                variant="banner"
                onReady={handleProviderToolReady}
              >
                {setupBanner}
              </ProviderToolGate>
            ) : setupBanner}

            {activeProviderRefreshFailed && activeRefreshProvider && !isEmpty ? (
              <ProviderRefreshError
                provider={activeRefreshProvider}
                onRetry={activeCatalogFamily && onProviderRailSelect
                  ? () => onProviderRailSelect(activeCatalogFamily, { force: true })
                  : undefined}
                getProviderLabel={refreshProviderLabel}
              />
            ) : null}

            {isEmpty && freeActive ? (
              <FreeModelsEmptyState
                // One instance per machine: its re-read belongs to one machine.
                key={runtimePin?.key ?? "tab"}
                runtimePin={runtimePin}
                // Where OpenCode is assumed (ADE Cloud), no download and no reload of this machine's list.
                opencodeInstalled={openCodeAssumed ? true : opencodeBinaryKnown ? opencodeBinaryInstalled : null}
                catalogRefreshing={openCodeAssumed ? false : activeProviderRefreshing}
                catalogRefreshFailed={openCodeAssumed ? false : activeProviderRefreshFailed}
                onReady={refreshFreeModelsMachine}
                {...(onProviderRailSelect && !openCodeAssumed ? { onRefresh: () => onProviderRailSelect("opencode", { force: true }) } : {})}
              />
            ) : isEmpty ? (
              <ModelPickerEmptyState
                selection={selection}
                searchActive={searchActive}
                opencodeBinaryInstalled={opencodeBinaryInstalled}
                opencodeBinaryKnown={opencodeBinaryKnown}
                refreshingProvider={activeProviderRefreshing ? activeRefreshProvider : null}
                refreshErrorProvider={activeProviderRefreshFailed ? activeRefreshProvider : null}
                onRetryRefresh={activeProviderFamily && onProviderRailSelect
                  ? () => onProviderRailSelect(activeProviderFamily, { force: true })
                  : undefined}
                providerAuthStatus={effectiveAuth}
                getProviderLabel={refreshProviderLabel}
                isProviderReady={providerIsReady}
                runtimePin={runtimePin}
                cli={allowCliOnlyModels}
                onProviderToolReady={handleProviderToolReady}
                unsupportedReason={activeUnsupportedReason}
                {...(onOpenSignIn
                  && (!activeProviderFamily || !hideSignInFamilies?.includes(activeProviderFamily))
                  ? { onOpenSignIn }
                  : {})}
              />
            ) : (
              <div
                data-model-picker-virtual-list="true"
                style={{
                  height: virtualListHeight,
                  position: "relative",
                }}
              >
                {renderedVirtualRows.map((virtualRow) => {
                  const m = visibleModels[virtualRow.index];
                  if (!m) return null;
                  const isFocused = virtualRow.index === focusedIndex;
                  const isActive = m.id === value;
                  return (
                    <div
                      key={virtualRow.key}
                        data-index={virtualRow.index}
                        data-focused={isFocused ? "true" : undefined}
                      className={cn(
                        "absolute left-0 top-0 w-full",
                        "pb-0.5",
                        isFocused && "outline-none [&>[role=option]:not([data-active])]:bg-fg/[0.04]",
                      )}
                      style={{
                        transform: `translateY(${virtualRow.start}px)`,
                      }}
                    >
                      <ModelListRow
                        model={m}
                        isFavorite={isFavorite(m.id)}
                        isActive={isActive}
                        isFocused={isFocused}
                        isAvailable={isAvailableForUse(m)}
                        needsSignIn={modelNeedsSignIn(m)}
                        reservesSignInSlot={listReservesSignIn}
                        onSelect={rowSelect}
                        onToggleFavorite={toggleFavorite}
                        index={virtualRow.index}
                        onFocus={rowFocus}
                        onCopyId={handleCopyId}
                        fastModeOn={!serviceTierMode && fastMode && isActive}
                        fastTier={isActive ? fastTier : null}
                        ultrafastEnabled={ultrafastEnabled}
                        effectiveFastTier={effectiveFastTier}
                        {...(!serviceTierMode && (onFastModeChange || onFastModeLocked) ? { onFastModeChange: rowFastChipChange } : {})}
                        {...(isActive && fastModeUnavailableReason ? { fastUnavailableReason: fastModeUnavailableReason } : {})}
                        {...(serviceTierMode ? {
                          serviceTierMode: true,
                          serviceTier: isActive ? serviceTier : null,
                          onServiceTierChange: rowServiceTierChange,
                        } : {})}
                        {...(onCopilotContextTierChange ? {
                          copilotContextTier: isActive ? copilotContextTier : "default",
                          onCopilotContextTierChange: rowCopilotContextTierChange,
                        } : {})}
                        omitProviderInDetail={providerScopedList && m.family === activeProviderFamily}
                        freeBadge={freeModelEntry(m)?.badge ?? null}
                        {...(adeFreeLock && isAdeFreeModelId(m.id) ? { lockedLine: adeFreeLock.line, lockedDimmed: adeFreeLock.dimmed } : {})}
                        {...(onOpenSignIn && !hideSignInFamilies?.includes(pickerFamilyForModel(m))
                          ? { onSignIn: rowSignIn }
                          : {})}
                      />
                    </div>
                  );
                })}
              </div>
            )}
              </>
            )}
          </div>
          <div className="shrink-0 px-1.5 pb-1.5">
            <MenuSettingsFooter
              entryId="agents.providers"
              label="Providers & accounts…"
              pin={runtimePin}
              onBeforeNavigate={onRequestClose}
            />
          </div>
          </div>
        </div>
      </div>
    </div>
  );
});

/**
 * The maker's mark on a sub-provider tab ("Anthropic (via Cursor)" gets the
 * Claude mark, "Cursor Composer" the Cursor one). Taken from the tab's first
 * model, which shares the tab's maker by construction; a catch-all group mixes
 * makers, so it gets no mark rather than a misleading one.
 */
const ProviderTabLogo = memo(function ProviderTabLogo({
  tabKey,
  model,
}: {
  tabKey: string;
  model: ModelDescriptor | undefined;
}) {
  // A free-model source mixes makers too, so it wears its host's mark.
  if (tabKey === `free:${ADE_FREE_MODELS_SOURCE_ID}`) return <ProviderLogo family={ADE_FREE_OPENCODE_PROVIDER_ID} size={12} className="shrink-0" />;
  if (tabKey === "free:opencode-zen") return <ProviderLogo family="opencode" size={12} className="shrink-0" />;
  if (!model || /(^|[:/])other$/i.test(tabKey) || tabKey.startsWith("free:")) return null;
  if (isPiRoutedModel(model) && model.piProviderId) {
    return <ProviderLogo family={model.piProviderId} size={12} className="shrink-0" />;
  }
  return (
    <ModelRowLogo
      modelFamily={model.family}
      cliCommand={model.cliCommand}
      modelId={model.id}
      providerModelId={model.providerModelId}
      {...(model.openCodeProviderId ? { openCodeProviderId: model.openCodeProviderId } : {})}
      size={12}
      className="shrink-0"
    />
  );
});

function cssEscape(value: string): string {
  if (typeof CSS !== "undefined" && typeof CSS.escape === "function") {
    return CSS.escape(value);
  }
  return value.replace(/[^a-zA-Z0-9_-]/g, (ch) => `\\${ch}`);
}
