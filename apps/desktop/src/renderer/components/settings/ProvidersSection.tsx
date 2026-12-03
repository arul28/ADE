/**
 * Settings → Agents & Models.
 *
 * A grid of providers, and one page per provider. This file owns the data —
 * one status probe, one set of handlers — and nothing about how any individual
 * provider looks: that lives in `providers/descriptors.tsx`. Before the split,
 * each provider was its own hand-written block here and the file had grown past
 * 1800 lines with six different vocabularies for "connected".
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  AgentChatModelCatalogRefreshProvider,
  AiConfig,
  AiApiKeyVerificationResult,
  AiProviderSignInCheck,
  AiSettingsStatus,
  ProjectConfigSnapshot,
  CursorSdkAuthEvent,
  CursorSdkAuthStatus,
} from "../../../shared/types";
import type {
  AcpProviderDiagnostics,
  OpenCodeProviderAuthMethods,
} from "../../../shared/types/config";
import { MODEL_CATALOG_REFRESH_PROVIDERS } from "../../../shared/types/chat";
import { isUnknownAdeActionMessage, isUnsupportedAdeActionError } from "../../../shared/codedError";
import { openCodeProviderDisplayName } from "../../../shared/opencodeProviders";
import { toggleDisabledProvider } from "../../../shared/providerEnablement";
import {
  getLocalProviderDefaultEndpoint,
  LOCAL_PROVIDER_LABELS,
  type LocalProviderFamily,
} from "../../../shared/modelRegistry";
import { CaretDown, CaretRight } from "@phosphor-icons/react";
import { providerBrand } from "./providers/providerBrand";
import { ProviderTileView, providerListMark } from "./providers/ProviderTileView";
import { connectionKeyFor, providerSignIn } from "./providers/providerSignInCommands";
import { signInMachineWords } from "./providers/signInSheetParts";
import { invalidateAiDiscoveryCache } from "../../lib/aiDiscoveryCache";
import { refreshRuntimeCatalogsForMachine } from "../shared/ModelPicker/sharedCatalogFetch";
import { checkProviderSignIn } from "../../lib/providerSignInCheck";
import { shouldRefreshAiStatusForChatEvent } from "../../lib/aiProviderStatus";
import { showToast } from "../app/toast/toastStore";
import {
  OpenCodeProviderDetailModal,
  useOpenCodeProviderDetail,
  type ApiKeySource,
  type OpenCodeProviderDetail,
} from "./OpenCodeProviderDetailModal";
import { SettingsToggle } from "./primitives";
import "./ProvidersSection.css";
import { CustomProvidersSection } from "./harnesses/CustomProvidersSection";
import { setUsageHeaderVisible, useUsageHeaderPreferences } from "../usage/usageHeaderPreferences";
import { availableProviderDescriptors, providerDescriptor, providerStatusFor } from "./providers/descriptors";
import { useProviderAccountCounts } from "./providers/accounts/useProviderInstances";
import { ProviderDetailPage } from "./providers/ProviderDetailPage";
import type { CursorSignInOutcome } from "./providers/ProviderSignInSheet";
import { CliSignInSheet, agentCliSignInSupported } from "./providers/CliSignInSheet";
import { TerminalSignInSheet } from "./providers/TerminalSignInSheet";
import { ComputerTile } from "./providers/computers/AccountPlaces";
import {
  computerLabel,
  providerAccounts,
  providerWhere,
  type ProviderWhere,
  type SignInComputer,
} from "./providers/computers/computerSignInsModel";
import { useComputerSignIns } from "./providers/computers/useComputerSignIns";
import { SIGNED_IN_LABEL } from "./providers/providerSignInView";
import { useSettingsMachines } from "./machines/settingsMachinesContext";
import { useAdeCloudEnabled } from "../../state/cloudAccess";
import { CloudMark } from "../remoteTargets/cloudBrand";
import { isProviderLoginProvider } from "../../../shared/types/providerLogins";
import { ADE_CLOUD_PLACE_ID, useProvidersPlace, useSettingsMachineScope } from "./SettingsMachineScope";
import { useSettingsProjectPin, withProjectSettingsBound } from "./ProjectCopyScope";
import { PROJECT_AI_CONFIG_ACTION, isMachineScopePin, machineScopeActionAllowed } from "../../../shared/machineScope";
import { AdeCloudProvidersView } from "./providers/cloud/AdeCloudProvidersView";
import { acpLoginCommand } from "./providers/acpProviders";
import { isAgentCliLoginProvider, type AgentCliLoginProvider } from "../../../shared/types";

import {
  AlertBanner,
  normalizeProviderVersion,
  prettifyProviderId,
} from "./providers/providerUi";
import type {
  AcpSettingsProviderId,
  LocalProviderDraft,
  LocalRuntimeRow,
  ProviderDescriptor,
  ProvidersViewContext,
  SettingsProviderId,
} from "./providers/types";
import { isAdeAvailable } from "../../lib/adeAvailability";
import { requirePin } from "../../state/repositoryScope";
import { plainErrorText } from "../../lib/plainError";
import { BRAND } from "../../../shared/brand";

const PROVIDER_STATUS_FAILED = `${BRAND.NAME} couldn't read the provider status.`;

const KIMI_PROVIDER_ID = "kimi-for-coding";
// Providers that have a tile of their own on this page. OpenCode's inventory
// also reports them, and listing them again under OpenCode read as a second,
// half-empty copy ("devin · Connected · 0 models").
const OPENCODE_CATALOG_EXCLUDED_IDS = new Set(["cursor", "ollama", "lmstudio", "devin"]);

const LOCAL_PROVIDER_SPECS: Array<{
  provider: LocalProviderFamily;
  label: string;
  description: string;
}> = [
  { provider: "lmstudio", label: "LM Studio", description: "OpenAI-compatible local server" },
  { provider: "ollama", label: "Ollama", description: "OpenAI-compatible local server" },
];

const API_KEY_PROVIDERS: Array<{
  provider: string;
  label: string;
  envVar: string;
  placeholder: string;
}> = [
  { provider: "anthropic", label: "Anthropic", envVar: "ANTHROPIC_API_KEY", placeholder: "sk-ant-..." },
  { provider: "openai", label: "OpenAI", envVar: "OPENAI_API_KEY", placeholder: "sk-..." },
  { provider: "google", label: "Google AI", envVar: "GOOGLE_API_KEY", placeholder: "AIza..." },
  { provider: "mistral", label: "Mistral", envVar: "MISTRAL_API_KEY", placeholder: "mistral-..." },
  { provider: "deepseek", label: "DeepSeek", envVar: "DEEPSEEK_API_KEY", placeholder: "sk-..." },
  { provider: "xai", label: "xAI", envVar: "XAI_API_KEY", placeholder: "xai-..." },
  { provider: "groq", label: "Groq", envVar: "GROQ_API_KEY", placeholder: "gsk_..." },
  { provider: "together", label: "Together AI", envVar: "TOGETHER_API_KEY", placeholder: "tg_..." },
  { provider: "openrouter", label: "OpenRouter", envVar: "OPENROUTER_API_KEY", placeholder: "sk-or-..." },
  { provider: "moonshotai", label: "Moonshot AI", envVar: "MOONSHOT_API_KEY", placeholder: "sk-..." },
];

/**
 * The provider list: one ordered list of small tiles — the maker's logo on a
 * tile of its colour, the name, the one fact that matters (accounts and
 * models when it works, what is wrong when it does not), one status chip and,
 * when it needs one, one action. Each tile opens the provider's own page,
 * where the rest lives.
 */

/**
 * One provider tile.
 *
 * The whole tile is the open button, so its accessible name ("Open Claude
 * Code settings") covers the chip and the fact — a screen reader that lands
 * on it hears what a sighted reader sees. The one quick action (Sign in,
 * Download, Review) is a sibling button, never nested inside it.
 */
function ProviderCard({
  descriptor,
  ctx,
  view,
  accountCount,
  hidden = false,
  onOpen,
}: {
  descriptor: ProviderDescriptor;
  ctx: ProvidersViewContext;
  view: CardView;
  /** Local logins for this provider. Only Claude and Codex can exceed one. */
  accountCount?: number;
  /** Folded away with "Not set up". */
  hidden?: boolean;
  onOpen: () => void;
}) {
  const { status, where } = view;
  const models = descriptor.models(ctx);
  const version = normalizeProviderVersion(descriptor.version?.(ctx));
  // A count of zero while the probe is still out is a claim we cannot make.
  // A disabled provider's count is real but beside the point.
  // A connected provider reporting none yet uses its defaults; "0 models"
  // beside "Connected" reads as broken.
  const showModelCount = status.state !== "checking" && status.state !== "disabled"
    && !(status.state === "connected" && models.length === 0);

  // A provider in trouble says what is wrong; a healthy one what it has. A
  // missing sign-in is a plain status on the tile: the provider's own message
  // can be a terminal command ("Run: codex login"), which belongs on its page.
  const healthy = status.state === "connected";
  // The chip already says "Not signed in" or "Unknown"; the fact line says
  // the account or what is wrong, never the chip again.
  const problem = status.errorLine
    ?? (healthy || status.state === "sign-in" || status.state === "unknown" ? null : status.message);
  const metaParts = [
    // The signed-in account first: it is the half of "Signed in" the chip
    // has no room for.
    ...(healthy && status.account ? [status.account] : []),
    // Only when there is more than one: "1 account" is noise on every tile.
    ...(accountCount && accountCount > 1 ? [`${accountCount} accounts`] : []),
    ...(showModelCount ? [`${models.length} model${models.length === 1 ? "" : "s"}`] : []),
    ...(version && healthy ? [version] : []),
  ];
  const { pin, isThisMachine, machineName } = useSettingsMachineScope();
  // A provider that is not set up has nothing to say yet beyond its chip. A
  // sign-in whose agent is still coming to this machine says so, never a
  // flat "Signed in" for a computer that cannot run it yet.
  const unset = status.state === "not-installed" || status.state === "disabled";
  const fact = status.settingUp
    ? `Signed in · setting up on ${signInMachineWords(isThisMachine, machineName)}`
    : unset
      ? null
      : problem ?? (metaParts.length > 0 ? metaParts.join(" · ") : healthy ? descriptor.credentialLine?.(ctx) ?? "Signed in" : null);

  // The providers whose login ADE runs open the sign-in sheet from the tile;
  // the rest (accounts, keys, their own pages) open the provider's page.
  const opensSheet = providerSignIn(descriptor.id) !== null || isAgentCliLoginProvider(descriptor.id);
  // A provider that is not set up is one whose pinned copy is not on this
  // machine yet: start (or retry) its download there and open the page,
  // which shows the progress.
  const startDownload = () => {
    void window.ade?.ai?.pinnedToolDownload?.({ provider: descriptor.id }, pin).catch(() => undefined);
    onOpen();
  };
  // "Unknown" offers the same sign-in: signing in again is the way to know.
  const action = view.quiet
    ? null
    : status.state === "sign-in" || status.state === "unknown"
    ? {
      label: "Sign in",
      aria: `Sign in to ${descriptor.label}`,
      run: () => (opensSheet ? ctx.actions.openSignIn(descriptor.id) : onOpen()),
    }
    : status.state === "not-installed" || view.download
      ? { label: "Download", aria: `Download ${descriptor.label} for this machine`, run: startDownload }
      : status.state === "attention"
        ? { label: "Review", aria: `Review ${descriptor.label}`, run: onOpen }
        : null;
  const brand = providerBrand(descriptor.id);
  // Every computer: how many accounts and where, unless something here is wrong.
  const count = where?.accounts ?? 0;
  const whereFact = count > 0 ? `${count} account${count === 1 ? "" : "s"}` : null;
  const shownFact = where && status.state !== "attention" && !status.settingUp ? null : fact;

  return (
    <ProviderTileView
      descriptor={descriptor}
      state={status.state}
      chipLabel={where && status.state === "connected" && where.computers.length && !view.chip ? null : view.chip ?? status.label}
      chipTone={view.chip ? undefined : PROVIDER_TAG_TONE[status.state]}
      facts={shownFact ? [{ text: shownFact }] : []}
      count={whereFact}
      places={where?.computers.length ? (
        <span className="ade-pvl-places">
          {where.computers.map((computer) => (
            <span key={computer.id} data-ph-mask=""><ComputerTile computer={computer} size={15} />{computerLabel(computer)}</span>
          ))}
        </span>
      ) : null}
      accent={brand.neutral ? "var(--color-fg)" : brand.accent}
      hidden={hidden}
      onOpen={onOpen}
      action={action ? { kind: "button", ...action } : null}
    />
  );
}

const PROVIDER_TAG_TONE: Record<ProviderDescriptorState, string | undefined> = {
  checking: undefined,
  connected: "ok",
  "sign-in": "warn",
  unknown: undefined,
  attention: "crit",
  "not-installed": undefined,
  disabled: undefined,
};

type ProviderDescriptorState = ReturnType<typeof providerStatusFor>["state"];

/** The order inside the one list: what works, then what asks for something, then the rest. */
const STATE_ORDER: Record<ProviderDescriptorState, number> = {
  connected: 0,
  attention: 1,
  "sign-in": 2,
  unknown: 3,
  checking: 4,
  "not-installed": 5,
  disabled: 6,
};
const UNSET_STATES: ReadonlySet<ProviderDescriptorState> = new Set(["not-installed", "disabled"]);

/** What a card says: this computer's status, or (with `where`) every computer's. */
type CardView = {
  status: ReturnType<typeof providerStatusFor>;
  where: ProviderWhere | null;
  /** In place of the status's own chip. */
  chip?: string;
  /** Nothing to ask for. */
  quiet?: boolean;
  /** Offer the download alone. */
  download?: boolean;
};

type Everywhere = {
  thisComputer: SignInComputer | null;
  where: ReadonlyMap<string, ProviderWhere>;
  /** Computers that gave no answer, so "Not set up" can't speak for them. */
  unasked: string[];
};

function cardView(descriptor: ProviderDescriptor, ctx: ProvidersViewContext, everywhere: Everywhere | null): CardView {
  const status = providerStatusFor(descriptor, ctx);
  const where = everywhere?.where.get(descriptor.id) ?? null;
  if (!everywhere || !where || status.state === "checking") return { status, where: null };
  const others = where.computers.filter((computer) => computer.kind !== "this");
  const savedHere = others.length < where.computers.length;
  // The status is what this computer says now; a saved sign-in is only what it had.
  if (status.state === "connected" || status.state === "attention") {
    const here = everywhere.thisComputer && (savedHere || status.label === SIGNED_IN_LABEL) ? [everywhere.thisComputer] : [];
    return { status, where: { ...where, computers: [...here, ...others] } };
  }
  // Its sign-in here stopped working: a real problem, beside where it still works.
  if (savedHere && status.state === "sign-in") {
    return others.length ? { status, where: { ...where, computers: others }, chip: "Sign in again here" } : { status, where: null };
  }
  if (where.computers.length) {
    return {
      status: { ...status, state: "connected" },
      where,
      // Signed in here, with the tool still to download: the one thing to offer.
      ...(savedHere && status.state === "not-installed" ? { download: true } : { quiet: true }),
      ...(status.state === "disabled" ? { chip: "Off here" } : {}),
    };
  }
  if (where.checking) return { status: { ...status, state: "checking", label: "Checking…" }, where: null };
  // Another computer can't say, so this is not "set up nowhere".
  if (where.unsure && status.state === "not-installed") return { status: { ...status, state: "unknown" }, where, chip: "Not set up here", quiet: true };
  return { status, where: null };
}

/** The list for every computer: one read per reachable computer when it opens. */
function EverywhereGrid(props: Omit<Parameters<typeof ProviderGrid>[0], "everywhere">) {
  const { descriptors } = props;
  const { available, computers, reads, account, names } = useComputerSignIns({ accounts: true });
  const everywhere = useMemo((): Everywhere | null => {
    if (!available) return null;
    const now = Date.now();
    const where = new Map<string, ProviderWhere>();
    for (const { id } of descriptors) {
      if (isProviderLoginProvider(id)) where.set(id, providerWhere(providerAccounts({ provider: id, computers, reads, account, names, now }), computers));
    }
    return {
      thisComputer: computers.find((computer) => computer.kind === "this") ?? null,
      where,
      unasked: computers.flatMap((computer) => {
        const state = reads.get(computer.id)?.state;
        return state === "offline" || state === "unreachable" || state === "failed" ? [computerLabel(computer)] : [];
      }),
    };
  }, [account, available, computers, descriptors, names, reads]);
  return <ProviderGrid {...props} everywhere={everywhere} />;
}

function ProviderGrid({
  descriptors,
  ctx,
  accountCounts,
  everywhere = null,
  onOpen,
}: {
  descriptors: ProviderDescriptor[];
  ctx: ProvidersViewContext;
  accountCounts: Partial<Record<string, number>>;
  everywhere?: Everywhere | null;
  onOpen: (id: string) => void;
}) {
  const [unsetOpen, setUnsetOpen] = useState(false);
  const card = (descriptor: ProviderDescriptor, view = cardView(descriptor, ctx, everywhere), hidden = false) => (
    <ProviderCard
      key={descriptor.id}
      descriptor={descriptor}
      ctx={ctx}
      view={view}
      hidden={hidden}
      {...(accountCounts[descriptor.id] != null ? { accountCount: accountCounts[descriptor.id] } : {})}
      onOpen={() => onOpen(descriptor.id)}
    />
  );
  // Until the first status lands every tile says Checking, and the list stays
  // in its given order rather than shuffling as answers arrive.
  if (ctx.status == null) {
    return <div className="ade-pvl-grid">{descriptors.map((descriptor) => card(descriptor))}</div>;
  }
  // One flat, keyed list in one parent — the divider included — so a tile
  // whose status lands is moved, not remounted, and keeps keyboard focus.
  const ordered = descriptors
    .map((descriptor, index) => ({ descriptor, index, view: cardView(descriptor, ctx, everywhere) }))
    .sort((a, b) => STATE_ORDER[a.view.status.state] - STATE_ORDER[b.view.status.state] || a.index - b.index);
  const set = ordered.filter((row) => !UNSET_STATES.has(row.view.status.state));
  const unset = ordered.filter((row) => UNSET_STATES.has(row.view.status.state));
  // With nothing set up yet, there is nothing to fold away behind.
  const foldable = set.length > 0 && unset.length > 0;
  const open = !foldable || unsetOpen;
  // One array, so every tile stays the same element when the divider appears.
  const children: React.ReactNode[] = set.map((row) => card(row.descriptor, row.view));
  if (foldable) {
    children.push(
      <button
        key="unset-divider"
        type="button"
        className="ade-pvl-divider"
        aria-expanded={open}
        aria-label={`${open ? "Hide" : "Show"} ${unset.length} providers that are not set up`}
        onClick={() => setUnsetOpen((value) => !value)}
      >
        <span className="ade-pvl-divider-label">Not set up</span>
        <span className="kit-num ade-pvl-divider-count">{unset.length}</span>
        {open ? null : (
          <span className="ade-pvl-divider-logos" aria-hidden>
            {unset.slice(0, 10).map((row) => <span key={row.descriptor.id}>{providerListMark(row.descriptor, 18)}</span>)}
          </span>
        )}
        {everywhere?.unasked.length ? <span className="ade-pvl-divider-note" data-ph-mask="">Not checked: {everywhere.unasked.join(", ")}</span> : null}
        <CaretDown size={11} weight="bold" className="ade-pvl-divider-caret" style={{ transform: open ? "rotate(180deg)" : undefined }} aria-hidden />
      </button>,
    );
  }
  for (const row of unset) children.push(card(row.descriptor, row.view, !open));
  return <div className="ade-pvl-grid">{children}</div>;
}

/** The way to DAEX Cloud's own sign-ins. */
function AdeCloudEntry() {
  const { openMachine } = useSettingsMachines();
  return (
    <div className="ade-pvl-tile ade-pvl-cloud">
      <button type="button" className="ade-pvl-open" onClick={() => openMachine(ADE_CLOUD_PLACE_ID, "agents")}>
        <span className="ade-pvl-logo" aria-hidden><CloudMark brand size={26} /></span>
        <span className="ade-pvl-id">
          <span className="ade-pvl-name">{BRAND.CLOUD_NAME}</span>
          <span className="ade-pvl-fact">The accounts its chats use</span>
        </span>
        <CaretRight size={14} aria-hidden />
      </button>
    </div>
  );
}

/** "12 coding agents · 3 ready, 2 need you", or "Checking…" before the first answer. */
function providerSummary(descriptors: ProviderDescriptor[], ctx: ProvidersViewContext): string {
  if (ctx.status == null) return `${descriptors.length} coding agents · checking…`;
  const states = descriptors.map((descriptor) => providerStatusFor(descriptor, ctx).state);
  const ready = states.filter((state) => state === "connected").length;
  const asking = states.filter((state) => state === "sign-in" || state === "unknown" || state === "attention").length;
  return [
    `${descriptors.length} coding agents`,
    [`${ready} ready`, asking > 0 ? `${asking} need${asking === 1 ? "s" : ""} you` : null].filter(Boolean).join(", "),
  ].join(" · ");
}

function buildLocalProviderDrafts(
  snapshot: ProjectConfigSnapshot | null | undefined,
  status: AiSettingsStatus | null | undefined,
): Record<LocalProviderFamily, LocalProviderDraft> {
  const configured = snapshot?.effective.ai?.localProviders ?? {};
  return Object.fromEntries(
    LOCAL_PROVIDER_SPECS.map((spec) => {
      const runtimeConnection = status?.runtimeConnections?.[spec.provider];
      const providerConfig = configured[spec.provider];
      return [spec.provider, {
        enabled: providerConfig?.enabled ?? true,
        endpoint:
          (typeof providerConfig?.endpoint === "string" && providerConfig.endpoint.trim().length
            ? providerConfig.endpoint.trim()
            : runtimeConnection?.endpoint?.trim())
          ?? getLocalProviderDefaultEndpoint(spec.provider),
        autoDetect: providerConfig?.autoDetect ?? true,
        preferredModelId: typeof providerConfig?.preferredModelId === "string" ? providerConfig.preferredModelId : "",
      }];
    }),
  ) as Record<LocalProviderFamily, LocalProviderDraft>;
}

type ProvidersSectionProps = {
  /** `?provider=<id>` — which provider's page to show, if any. */
  providerParam?: string | null;
  /** Lets the settings shell keep the URL in step with the sub-view. */
  onProviderChange?: (providerId: string | null) => void;
  /** `#ai-harnesses` — scroll the Custom section into view on mount. */
  harnessesParam?: boolean;
};

const CATALOG_REFRESH_PROVIDERS: ReadonlySet<string> = new Set<AgentChatModelCatalogRefreshProvider>(MODEL_CATALOG_REFRESH_PROVIDERS);

function catalogRefreshProviderOf(provider: SettingsProviderId | undefined): AgentChatModelCatalogRefreshProvider | undefined {
  return provider && CATALOG_REFRESH_PROVIDERS.has(provider) ? provider as AgentChatModelCatalogRefreshProvider : undefined;
}

function toastActionError(title: string, err: unknown): void {
  showToast({ tone: "error", title, message: plainErrorText(err, "That didn't work.") });
}

/**
 * Settings › Providers for the place the title picker names: one machine, or
 * ADE Cloud. Two components, so switching place never changes a component's
 * hooks (the machine scope stays This computer's on ADE Cloud, so nothing
 * above remounts).
 */
export function ProvidersSection(props: ProvidersSectionProps = {}) {
  const place = useProvidersPlace();
  if (place === "ade-cloud") return <AdeCloudProvidersView providerParam={props.providerParam ?? null} onProviderChange={props.onProviderChange} />;
  return <MachineProvidersSection {...props} />;
}

function MachineProvidersSection({
  providerParam = null,
  onProviderChange,
  harnessesParam = false,
}: ProvidersSectionProps) {
  const usageHeaderPreferences = useUsageHeaderPreferences();
  // The machine whose providers this page shows. Every runtime call below
  // carries `pin` (null = the tab's binding); the page is
  // remounted per machine, so a pin never changes under a live closure.
  const { pin, isThisMachine, machineName } = useSettingsMachineScope();
  // The project's AI config on this machine (disabled providers, local model
  // servers, custom slugs) is the one part of the page that is the project's:
  // it goes to this repository's copy there, never the machine route (which
  // does not answer `PROJECT_AI_CONFIG_ACTION`). Everything else is the
  // computer's, on `pin`. Null with no copy there: nothing to edit.
  const projectPin = useSettingsProjectPin();
  const projectPinKey = projectPin?.key ?? null;
  const projectConfigEditable = projectPin != null
    && (!isMachineScopePin(projectPin)
      || machineScopeActionAllowed(PROJECT_AI_CONFIG_ACTION.domain, PROJECT_AI_CONFIG_ACTION.action));
  // The project's copy is read and written under a bound: its folder can sit
  // on a drive that stops answering, and the rest of the page must not wait.
  const projectCall = useCallback(<T,>(call: Promise<T>): Promise<T> =>
    withProjectSettingsBound(call, machineName, isThisMachine), [isThisMachine, machineName]);
  // Claude and Codex can hold several local logins; the row says how many so
  // the count is visible without opening the page.
  const place = useProvidersPlace();
  const accountCounts = useProviderAccountCounts(place !== "everywhere" && providerParam == null);
  const [status, setStatus] = useState<AiSettingsStatus | null>(null);
  const [projectConfigSnapshot, setProjectConfigSnapshot] = useState<ProjectConfigSnapshot | null>(null);
  const [storedProviders, setStoredProviders] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [editingLocalProvider, setEditingLocalProvider] = useState<LocalProviderFamily | null>(null);
  const [savingLocalProvider, setSavingLocalProvider] = useState<LocalProviderFamily | null>(null);
  const [localProviderDrafts, setLocalProviderDrafts] = useState<Record<LocalProviderFamily, LocalProviderDraft>>(() =>
    buildLocalProviderDrafts(null, null),
  );
  const [error, setError] = useState<string | null>(null);
  const [dismissedApiKeyStoreWarning, setDismissedApiKeyStoreWarning] = useState<string | null>(null);
  const [verifyingProvider, setVerifyingProvider] = useState<string | null>(null);
  const [verificationByProvider, setVerificationByProvider] = useState<Record<string, AiApiKeyVerificationResult>>({});
  const [authMethods, setAuthMethods] = useState<OpenCodeProviderAuthMethods | null>(null);
  const [authMethodsError, setAuthMethodsError] = useState<string | null>(null);
  const [detailProviderId, setDetailProviderId] = useState<string | null>(null);
  const [providerSearch, setProviderSearch] = useState("");
  const [refreshingCatalog, setRefreshingCatalog] = useState(false);
  const [customModelSlugs, setCustomModelSlugs] = useState("");
  const [savingAdvanced, setSavingAdvanced] = useState(false);
  const [statusLoadError, setStatusLoadError] = useState<string | null>(null);
  const [cursorAuth, setCursorAuth] = useState<CursorSdkAuthStatus | null>(null);
  const [cursorLoginBusy, setCursorLoginBusy] = useState(false);
  const [cursorLoginUrl, setCursorLoginUrl] = useState<string | null>(null);
  const [savingDisabledFor, setSavingDisabledFor] = useState<SettingsProviderId | null>(null);
  // ACP CLI facts. Loaded when a provider's page opens, because reading them
  // spawns the CLI — see `acpProviderDiagnostics` in main.
  const [acpDiagnostics, setAcpDiagnostics] = useState<Partial<Record<AcpSettingsProviderId, AcpProviderDiagnostics>>>({});
  const [acpDiagnosticsBusy, setAcpDiagnosticsBusy] = useState<AcpSettingsProviderId | null>(null);
  const [acpDoctorBusy, setAcpDoctorBusy] = useState<AcpSettingsProviderId | null>(null);
  const [acpDiagnosticsError, setAcpDiagnosticsError] = useState<Partial<Record<AcpSettingsProviderId, string>>>({});
  /** The sign-in sheet the tiles and the terminal fallbacks open: the headless CLI login, or a terminal. */
  const [signInRequest, setSignInRequest] = useState<
    { kind: "cli"; provider: AgentCliLoginProvider; expectedAccount: string | null } | { kind: "terminal"; provider: SettingsProviderId } | null
  >(null);
  const [signInChecks, setSignInChecks] = useState<Partial<Record<SettingsProviderId, AiProviderSignInCheck>>>({});
  const [signInCheckBusy, setSignInCheckBusy] = useState<SettingsProviderId | null>(null);
  // Which provider's page is open. Seeded and re-seeded from `?provider=`, but
  // owned here so the section works standalone (and in tests) without a router
  // that writes search params.
  const [selectedProviderId, setSelectedProviderId] = useState<string | null>(providerParam);
  const statusKnownRef = useRef(false);
  const pendingRefreshTimerRef = useRef<number | null>(null);
  // Seed the slugs field from config exactly once — saves send the full list
  // (replace semantics), so the field must start from what's persisted or a
  // save would silently wipe existing entries.
  const slugsSeededRef = useRef(false);

  useEffect(() => {
    setSelectedProviderId(providerParam);
  }, [providerParam]);

  // Custom is a section of this page now, not a sub-view: the `#ai-harnesses`
  // deeplink (and `?harnesses=1`) scroll to it instead of replacing the page.
  useEffect(() => {
    if (!harnessesParam) return;
    const frame = window.requestAnimationFrame(() => {
      document.getElementById("ai-harnesses")?.scrollIntoView?.({ block: "start" });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [harnessesParam]);

  const selectProvider = useCallback((next: string | null) => {
    setSelectedProviderId(next);
    onProviderChange?.(next);
  }, [onProviderChange]);

  /**
   * `refreshProvider`: the one provider whose sign-in changed. The chat model
   * lists then re-read only that provider's, not every provider's (a full
   * refresh starts several provider processes).
   */
  const refreshStatus = useCallback(async (options?: { force?: boolean; silent?: boolean; refreshOpenCodeInventory?: boolean; refreshProvider?: SettingsProviderId }): Promise<AiSettingsStatus | null> => {
    if (!options?.silent) {
      setLoading(true);
      if (!statusKnownRef.current) setStatusLoadError(null);
    }
    setError(null);
    const reportError = (err: unknown) => setError(plainErrorText(err, PROVIDER_STATUS_FAILED));
    // Four separate reads, each shown when it lands: the tiles wait only on
    // the status, never on the config, the key list or Cursor's sign-in.
    const statusRead = window.ade.ai.getStatus({
      force: options?.force === true,
      refreshOpenCodeInventory: options?.refreshOpenCodeInventory === true,
    }, pin).then(
      (next) => {
        statusKnownRef.current = true;
        setStatusLoadError(null);
        setStatus(next as AiSettingsStatus);
        return next as AiSettingsStatus;
      },
      (err: unknown) => {
        const message = plainErrorText(err, PROVIDER_STATUS_FAILED);
        if (!statusKnownRef.current) setStatusLoadError(message);
        setError(message);
        return null;
      },
    ).finally(() => {
      if (!options?.silent) setLoading(false);
    });
    const configRead = Promise.resolve().then(() => (
      projectConfigEditable ? projectCall(window.ade.projectConfig.get(requirePin(projectPin))) : null
    )).then(
      (next) => {
        setProjectConfigSnapshot(next);
        return next;
      },
      (err: unknown) => {
        reportError(err);
        return null;
      },
    );
    const keysRead = window.ade.ai.listApiKeys(pin).then(
      (next) => setStoredProviders(next.map((entry) => entry.trim().toLowerCase()).filter(Boolean)),
      reportError,
    );
    const cursorRead = window.ade.ai.cursorAuthStatus(pin).then(
      (next) => {
        if (!next) return;
        setCursorAuth(next);
        if (next.loginInProgress) {
          setCursorLoginBusy(true);
          if (next.loginUrl) setCursorLoginUrl(next.loginUrl);
        }
      },
      () => undefined,
    );
    const [nextStatus, nextProjectConfig] = await Promise.all([statusRead, configRead, keysRead, cursorRead]);
    if (nextStatus && nextProjectConfig && editingLocalProvider == null && savingLocalProvider == null) {
      setLocalProviderDrafts(buildLocalProviderDrafts(nextProjectConfig, nextStatus));
    }
    // A forced read follows a change on this machine (a setup, a key, a
    // sign-in, a refresh). The chat's "@" menu and model picker hold their own
    // copy of this machine's model list, so read those again too, in the
    // background. An OpenCode inventory read re-probes OpenCode there as well.
    if (nextStatus && (options?.force || options?.refreshOpenCodeInventory)) {
      const catalogProvider = options.refreshOpenCodeInventory ? "opencode" : catalogRefreshProviderOf(options.refreshProvider);
      void refreshRuntimeCatalogsForMachine(pin, catalogProvider ? { refreshProvider: catalogProvider } : undefined);
    }
    return nextStatus;
  }, [editingLocalProvider, pin, projectCall, projectConfigEditable, projectPin, savingLocalProvider]);

  const loadAuthMethods = useCallback(async () => {
    try {
      const result = await window.ade.ai.opencodeAuthMethods(pin);
      setAuthMethods(result.methods ?? {});
      setAuthMethodsError(null);
    } catch (err) {
      // Keep any previously loaded methods so an intermittent failure does not
      // wipe SuperGrok / ChatGPT OAuth rows mid-session.
      setAuthMethodsError(plainErrorText(err, `${BRAND.NAME} couldn't read the sign-in options.`));
    }
  }, [pin]);

  useEffect(() => {
    // Cold paint is the plain status read: saved logins off disk and the
    // caches the main process already holds. It starts no CLI, agent or
    // server, so the page draws without waiting on any of them.
    void refreshStatus();
    void loadAuthMethods();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (slugsSeededRef.current) return;
    // The project's own list, which is what a save writes; the machine
    // route's status carries no project's.
    const persisted = projectConfigSnapshot?.effective.ai?.customModelSlugs
      ?? (projectConfigEditable ? undefined : status?.customModelSlugs);
    if (!persisted) return;
    slugsSeededRef.current = true;
    // Never clobber text the user typed while the initial probe was loading.
    setCustomModelSlugs((current) => (current === "" && persisted.length ? persisted.join(", ") : current));
  }, [projectConfigEditable, projectConfigSnapshot?.effective.ai?.customModelSlugs, status?.customModelSlugs]);

  // The Cursor status feed re-subscribes only when the machine changes.
  // Re-subscribing when `refreshStatus` changes identity would re-anchor a
  // pinned feed at its live head and drop a "success" emitted in between.
  const refreshStatusRef = useRef(refreshStatus);
  refreshStatusRef.current = refreshStatus;
  useEffect(() => {
    const unsubscribe = window.ade.ai.onCursorAuthStatus((event: CursorSdkAuthEvent) => {
      if (event.url) setCursorLoginUrl(event.url);
      if (event.state === "pending") setCursorLoginBusy(true);
      if (event.state === "success" || event.state === "error" || event.state === "cancelled" || event.state === "logged-out") {
        setCursorLoginBusy(false);
        if (event.state === "success" || event.state === "logged-out" || event.state === "cancelled") {
          setCursorLoginUrl(null);
        }
        // Cursor's sign-in says nothing about OpenCode's providers, so this
        // reads the saved logins again and leaves OpenCode's server alone;
        // only Cursor's rows in the chat model lists are read again.
        void refreshStatusRef.current({ force: true, silent: true, refreshProvider: "cursor" });
      }
      if (event.state === "error" && event.error) showToast({ tone: "error", title: "Cursor sign-in failed", message: event.error });
      if (event.state === "success") {
        showToast({ tone: "success", title: event.email ? `Signed in as ${event.email}` : "Signed in with Cursor" });
      }
    }, pin);
    return unsubscribe;
  }, [pin]);

  useEffect(() => {
    // A convenience refresh when this machine's chats change model state.
    // Another machine's chat feed is not subscribed here; its status refreshes
    // on open and on every action instead.
    // This computer's own chats, through its copy of the project.
    const chatPin = isThisMachine && projectPin?.kind === "local" ? projectPin : null;
    if (!chatPin) return undefined;
    const unsubscribe = window.ade.agentChat.onEvent((envelope) => {
      if (!shouldRefreshAiStatusForChatEvent(envelope)) return;
      if (pendingRefreshTimerRef.current != null) return;
      pendingRefreshTimerRef.current = window.setTimeout(() => {
        pendingRefreshTimerRef.current = null;
        void refreshStatus({ silent: true });
      }, 120);
    }, chatPin);
    return () => {
      unsubscribe();
      if (pendingRefreshTimerRef.current != null) {
        window.clearTimeout(pendingRefreshTimerRef.current);
        pendingRefreshTimerRef.current = null;
      }
    };
    // `projectPinKey` carries the copy's identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isThisMachine, projectPinKey, refreshStatus]);

  const detectedAuth = useMemo(() => status?.detectedAuth ?? [], [status?.detectedAuth]);
  // Keep provider tiles neutral while the status payload is unavailable. A
  // failed first probe must not be presented as a real "Not installed" state.
  const isInitialCheckInFlight = status == null;
  const opencodeProviders = useMemo(() => status?.opencodeProviders ?? [], [status?.opencodeProviders]);

  const apiKeySources = useMemo(() => {
    const map = new Map<string, ApiKeySource>();
    const sourceForKey = (source: string | undefined): ApiKeySource | null =>
      source === "store" || source === "env" || source === "config" ? source : null;
    for (const entry of detectedAuth) {
      const source = sourceForKey(entry.source);
      if (entry.type === "api-key" && entry.provider && source) {
        map.set(entry.provider.toLowerCase(), source);
      } else if (entry.type === "openrouter" && source) {
        map.set("openrouter", source);
      }
    }
    return map;
  }, [detectedAuth]);

  const hasKeyFor = useCallback(
    (providerId: string) => apiKeySources.has(providerId) || storedProviders.includes(providerId),
    [apiKeySources, storedProviders],
  );

  const localRuntimes = useMemo((): LocalRuntimeRow[] => {
    const availableModelIds = status?.availableModelIds ?? [];
    const runtimeConnections = status?.runtimeConnections ?? {};
    return LOCAL_PROVIDER_SPECS.map((spec) => {
      const runtimeConnection = runtimeConnections[spec.provider] ?? null;
      const detected = detectedAuth.find(
        (entry): entry is { type: "local"; provider: LocalProviderFamily; endpoint: string } =>
          entry.type === "local" && entry.provider === spec.provider,
      ) ?? null;
      const modelIds = runtimeConnection?.loadedModelIds?.length
        ? runtimeConnection.loadedModelIds.filter((rawId) => String(rawId ?? "").trim().startsWith(`${spec.provider}/`))
        : availableModelIds.filter((rawId) => String(rawId ?? "").trim().startsWith(`${spec.provider}/`));
      return {
        ...spec,
        endpoint: runtimeConnection?.endpoint ?? detected?.endpoint ?? getLocalProviderDefaultEndpoint(spec.provider),
        health: runtimeConnection?.health ?? null,
        blocker: runtimeConnection?.blocker ?? null,
        runtimeAvailable: runtimeConnection?.runtimeAvailable ?? false,
        detected,
        modelIds,
        hasModels: modelIds.length > 0,
      };
    });
  }, [detectedAuth, status?.availableModelIds, status?.runtimeConnections]);

  const apiKeyStoreNotice = useMemo((): { tone: "warning" | "info"; message: string } | null => {
    const warning = (message: string) => ({ tone: "warning" as const, message });
    if (status?.apiKeyStore?.legacyPlaintextDetected) {
      return warning(`Legacy plaintext API keys were detected in secrets/api-keys.json in this project's data folder. ${BRAND.NAME} now uses encrypted safeStorage, and plaintext keys are no longer loaded. Re-enter any keys you still need.`);
    }
    if (status?.apiKeyStore?.macosKeychainError) {
      return warning(status.apiKeyStore.macosKeychainError);
    }
    // Until the OS credential store answers, ADE has not tried to read the
    // keys yet, so neither failure message below would be true.
    if (status?.apiKeyStore?.secureStorageChecking) {
      return {
        tone: "info",
        message: `${BRAND.NAME} is waiting for the system keychain. Your saved API keys show here after you answer its prompt.`,
      };
    }
    if (status?.apiKeyStore?.decryptionFailed) {
      if (status.apiKeyStore.macosKeychainAvailable) {
        return warning("An older encrypted API key file could not be decrypted from this app identity. New keys are stored in macOS Keychain; re-enter any missing keys.");
      }
      return warning("Encrypted API keys exist but could not be decrypted on this machine. Re-enter the affected keys to continue using them.");
    }
    if (status?.apiKeyStore?.secureStorageAvailable === false) {
      return warning(`OS secure storage is unavailable, so ${BRAND.NAME} cannot persist API keys locally right now.`);
    }
    return null;
  }, [status?.apiKeyStore]);
  const visibleApiKeyStoreNotice =
    apiKeyStoreNotice && dismissedApiKeyStoreWarning !== apiKeyStoreNotice.message
      ? apiKeyStoreNotice
      : null;
  // The keychain prompt takes focus from this window, and answering it gives
  // focus back. Read the status again then, so the keys show without a manual
  // refresh. The listener exists only while the check waits.
  const secureStorageChecking = status?.apiKeyStore?.secureStorageChecking === true;
  useEffect(() => {
    if (!secureStorageChecking) return undefined;
    const onFocus = () => {
      void refreshStatusRef.current({ force: true, silent: true });
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [secureStorageChecking]);

  // Unified OpenCode provider catalog: inventory + auth methods + known API key rows.
  const openCodeCatalog = useMemo((): OpenCodeProviderDetail[] => {
    const byId = new Map<string, OpenCodeProviderDetail>();
    const inventoryById = new Map(
      opencodeProviders.map((p) => [p.id, p] as const),
    );
    const apiById = new Map(API_KEY_PROVIDERS.map((p) => [p.provider, p] as const));

    const upsert = (id: string, patch: Partial<OpenCodeProviderDetail> = {}) => {
      if (OPENCODE_CATALOG_EXCLUDED_IDS.has(id)) return;
      const apiSpec = apiById.get(id);
      const inventory = inventoryById.get(id);
      const prev = byId.get(id);
      const methods = patch.methods ?? prev?.methods ?? authMethods?.[id] ?? [];
      byId.set(id, {
        id,
        name: patch.name ?? prev?.name ?? inventory?.name ?? apiSpec?.label ?? prettifyProviderId(id),
        methods,
        connected: patch.connected ?? prev?.connected ?? inventory?.connected === true,
        signedIn: patch.signedIn ?? prev?.signedIn ?? inventory?.signedIn === true,
        hasKey: hasKeyFor(id) || Boolean(patch.credentialSource ?? prev?.credentialSource ?? inventory?.credentialSource),
        modelCount: patch.modelCount ?? prev?.modelCount ?? inventory?.modelCount,
        envVars: patch.envVars
          ?? prev?.envVars
          ?? (inventory?.envVars?.length ? inventory.envVars : undefined)
          ?? (apiSpec?.envVar ? [apiSpec.envVar] : undefined),
        credentialSource: patch.credentialSource
          ?? prev?.credentialSource
          ?? inventory?.credentialSource,
        verificationSupported: patch.verificationSupported
          ?? prev?.verificationSupported
          ?? (apiSpec ? true : undefined),
        envVar: patch.envVar
          ?? prev?.envVar
          ?? (inventory?.envVars?.length === 1 ? inventory.envVars[0] : undefined)
          ?? apiSpec?.envVar,
        placeholder: patch.placeholder ?? prev?.placeholder ?? apiSpec?.placeholder,
      });
    };

    for (const p of opencodeProviders) {
      upsert(p.id, {
        // The host names OpenCode's own services; a summary from an older
        // host still carries OpenCode's name for them.
        name: openCodeProviderDisplayName(p.id, p.name),
        modelCount: p.modelCount,
        connected: p.connected,
        signedIn: p.signedIn === true,
        envVars: p.envVars,
      });
    }
    for (const [id, methods] of Object.entries(authMethods ?? {})) {
      upsert(id, { methods });
    }
    for (const api of API_KEY_PROVIDERS) {
      upsert(api.provider, {
        name: api.label,
        envVar: api.envVar,
        envVars: [api.envVar],
        placeholder: api.placeholder,
      });
    }
    // Kimi for Coding is ADE's known API-key path; keep OpenCode-advertised methods if present.
    const kimiInventory = inventoryById.get(KIMI_PROVIDER_ID);
    upsert(KIMI_PROVIDER_ID, {
      name: "Kimi for Coding",
      envVar: "KIMI_API_KEY",
      envVars: ["KIMI_API_KEY"],
      placeholder: "sk-…",
      connected: kimiInventory?.connected === true || hasKeyFor(KIMI_PROVIDER_ID),
    });

    return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name));
  }, [authMethods, opencodeProviders, hasKeyFor]);

  const openCodeCatalogById = useMemo(
    () => new Map(openCodeCatalog.map((row) => [row.id, row] as const)),
    [openCodeCatalog],
  );

  // A provider OpenCode reports as connected stays visible even when it has no
  // models yet, so the user can inspect its status. A stored key also stays visible.
  const connectedOpenCodeProviders = useMemo(
    () => openCodeCatalog.filter((p) => p.hasKey || p.connected),
    [openCodeCatalog],
  );

  const popularOpenCodeProviders = useMemo(() => {
    const popularIds = [
      ...API_KEY_PROVIDERS.map((p) => p.provider),
      ...Object.keys(authMethods ?? {}).filter((id) => authMethods?.[id]?.some((m) => m.type === "oauth" || m.type === "cloud")),
      KIMI_PROVIDER_ID,
    ];
    const connectedIds = new Set(
      openCodeCatalog.filter((p) => p.connected || p.hasKey).map((p) => p.id),
    );
    const seen = new Set<string>();
    const list: OpenCodeProviderDetail[] = [];
    for (const id of popularIds) {
      if (seen.has(id) || connectedIds.has(id)) continue;
      seen.add(id);
      const row = openCodeCatalogById.get(id);
      if (row) list.push(row);
    }
    return list;
  }, [openCodeCatalog, openCodeCatalogById, authMethods]);

  const searchableOpenCodeProviders = useMemo(() => {
    const query = providerSearch.trim().toLowerCase();
    return openCodeCatalog
      .filter((p) => !query || p.id.toLowerCase().includes(query) || p.name.toLowerCase().includes(query))
      .sort((a, b) => (b.modelCount ?? 0) - (a.modelCount ?? 0));
  }, [openCodeCatalog, providerSearch]);

  const { provider: detailProvider, signInVia: detailSignInVia } = useOpenCodeProviderDetail(
    detailProviderId,
    openCodeCatalog,
  );
  const openProviderDetail = useCallback((id: string) => {
    // Always use the unified provider modal (OAuth + API key), including Kimi.
    setDetailProviderId(id);
  }, []);

  const deleteApiKey = useCallback(async (provider: string, options?: { alsoOpenCode?: boolean }) => {
    try {
      if (options?.alsoOpenCode) {
        const result = await window.ade.ai.clearOpencodeProviderKey({ providerId: provider }, pin);
        if (!result.ok) {
          throw new Error(result.error || "OpenCode could not remove the provider key.");
        }
      }
      await window.ade.ai.deleteApiKey(provider, pin);
      invalidateAiDiscoveryCache();
      const label =
        API_KEY_PROVIDERS.find((row) => row.provider === provider)?.label
        ?? (provider === KIMI_PROVIDER_ID ? "Kimi for Coding" : prettifyProviderId(provider));
      showToast({ tone: "success", title: `${label} disconnected` });
      setVerificationByProvider((prev) => {
        const next = { ...prev };
        delete next[provider];
        return next;
      });
      await refreshStatus({ force: true, refreshOpenCodeInventory: true });
    } catch (err) {
      toastActionError("Couldn't disconnect", err);
      // Re-throw so nested modals (detail overlay) can show the failure in-dialog.
      throw err instanceof Error ? err : new Error(String(err));
    }
  }, [pin, refreshStatus]);

  const verifyApiKey = useCallback(async (provider: string) => {
    setVerifyingProvider(provider);
    setVerificationByProvider((prev) => {
      const next = { ...prev };
      delete next[provider];
      return next;
    });
    try {
      invalidateAiDiscoveryCache();
      const result = await window.ade.ai.verifyApiKey(provider, pin);
      invalidateAiDiscoveryCache();
      await refreshStatus({ force: true, refreshOpenCodeInventory: true });
      setVerificationByProvider((prev) => ({ ...prev, [provider]: result }));
      if (result.ok) {
        showToast({ tone: "success", title: `${provider} connection verified` });
      } else {
        showToast({ tone: "error", title: `${provider} verification failed`, message: result.message || undefined });
      }
    } catch (err) {
      toastActionError("Couldn't verify the key", err);
    } finally {
      setVerifyingProvider(null);
    }
  }, [pin, refreshStatus]);

  const loginWithCursor = useCallback(async (): Promise<CursorSignInOutcome> => {
    setCursorLoginBusy(true);
    try {
      const result = await window.ade.ai.cursorAuthLogin(pin);
      if (!result.ok) {
        showToast({ tone: "error", title: "Cursor sign-in failed", message: result.error || undefined });
        return { ok: false, error: result.error || "Cursor sign-in failed." };
      }
      setVerifyingProvider("cursor");
      invalidateAiDiscoveryCache();
      // The key check is Cursor's sign-in check: it asks Cursor itself.
      const verification = await window.ade.ai.verifyApiKey("cursor", pin);
      invalidateAiDiscoveryCache();
      await refreshStatus({ force: true, refreshProvider: "cursor" });
      setVerificationByProvider((prev) => ({ ...prev, cursor: verification }));
      setSignInChecks((prev) => ({
        ...prev,
        cursor: {
          provider: "cursor",
          state: verification.ok ? "signed-in" : "unknown",
          reason: verification.ok ? null : verification.message || null,
          account: result.email ?? null,
          checkedAt: verification.verifiedAt,
        },
      }));
      if (verification.ok) {
        showToast({ tone: "success", title: result.email ? `Signed in as ${result.email}` : "Cursor connection verified" });
        setCursorLoginUrl(null);
        return { ok: true, email: result.email ?? null };
      }
      showToast({ tone: "error", title: "Cursor verification failed", message: verification.message || undefined });
      return { ok: false, error: verification.message || "Cursor verification failed." };
    } catch (err) {
      const message = plainErrorText(err, `${BRAND.NAME} couldn't sign in to Cursor.`);
      showToast({ tone: "error", title: "Cursor sign-in failed", message });
      return { ok: false, error: message };
    } finally {
      setCursorLoginBusy(false);
      setVerifyingProvider(null);
    }
  }, [pin, refreshStatus]);

  const logoutCursor = useCallback(async () => {
    try {
      const result = await window.ade.ai.cursorAuthLogout(pin);
      if (!result.ok) {
        showToast({ tone: "error", title: "Cursor sign-out failed", message: result.error || undefined });
        return;
      }
      invalidateAiDiscoveryCache();
      await refreshStatus({ force: true, refreshProvider: "cursor" });
      setVerificationByProvider((prev) => {
        const next = { ...prev };
        delete next.cursor;
        return next;
      });
      setSignInChecks((prev) => {
        const next = { ...prev };
        delete next.cursor;
        return next;
      });
      showToast({ tone: "success", title: "Signed out of Cursor" });
    } catch (err) {
      toastActionError("Couldn't sign out of Cursor", err);
    }
  }, [pin, refreshStatus]);

  const cancelCursorLogin = useCallback(async () => {
    try {
      await window.ade.ai.cursorAuthCancel(pin);
    } catch (err) {
      toastActionError("Couldn't cancel Cursor sign-in", err);
    } finally {
      setCursorLoginBusy(false);
    }
  }, [pin]);

  const handleRefreshCatalog = useCallback(async () => {
    setRefreshingCatalog(true);
    try {
      await window.ade.ai.refreshModelsDev(pin);
      await refreshStatus({ force: true, refreshOpenCodeInventory: true });
    } catch (err) {
      toastActionError("Couldn't refresh the model catalog", err);
    } finally {
      setRefreshingCatalog(false);
    }
  }, [pin, refreshStatus]);

  const handleSubscriptionConnected = useCallback(async (providerId: string, providerName: string) => {
    const before = status?.availableModelIds?.length ?? 0;
    // OpenCode's own sign-in check asks its server for the provider list again
    // on the page's machine (what the inventory refresh here did), drops the
    // renderer's caches, and records the verdict; the read after it is fresh.
    const check = await checkProviderSignIn("opencode", pin);
    setSignInChecks((prev) => ({ ...prev, opencode: check }));
    const next = await refreshStatus({ force: true });
    void loadAuthMethods();
    const after = next?.availableModelIds?.length ?? before;
    const modelCount =
      next?.opencodeProviders?.find((p) => p.id === providerId)?.modelCount
      ?? Math.max(0, after - before);
    showToast({
      tone: "success",
      title: `${providerName} connected`,
      message: `${modelCount} model${modelCount === 1 ? "" : "s"} added`,
    });
  }, [status?.availableModelIds, refreshStatus, loadAuthMethods, pin]);

  const saveCustomModelSlugs = useCallback(async () => {
    const slugs = customModelSlugs.split(",").map((s) => s.trim()).filter(Boolean);
    setSavingAdvanced(true);
    try {
      await projectCall(window.ade.ai.updateConfig({
        customModelSlugs: slugs,
      }, requirePin(projectPin)));
      invalidateAiDiscoveryCache();
      showToast({ tone: "success", title: "Custom model slugs saved" });
      await refreshStatus({ force: true, refreshOpenCodeInventory: true });
    } catch (err) {
      toastActionError("Couldn't save custom model slugs", err);
    } finally {
      setSavingAdvanced(false);
    }
  }, [projectCall, projectPin, customModelSlugs, refreshStatus]);

  const updateLocalProviderDraft = useCallback((
    provider: LocalProviderFamily,
    patch: Partial<LocalProviderDraft>,
  ) => {
    setLocalProviderDrafts((prev) => ({
      ...prev,
      [provider]: {
        ...prev[provider],
        ...patch,
      },
    }));
  }, []);

  const beginEditingLocalRuntime = useCallback((provider: LocalProviderFamily) => {
    setEditingLocalProvider(provider);
  }, []);

  const cancelEditingLocalRuntime = useCallback(() => {
    setEditingLocalProvider(null);
    setLocalProviderDrafts(buildLocalProviderDrafts(projectConfigSnapshot, status));
  }, [projectConfigSnapshot, status]);

  const saveLocalProvider = useCallback(async (provider: LocalProviderFamily) => {
    const draft = localProviderDrafts[provider];
    if (!draft) return;
    setSavingLocalProvider(provider);
    try {
      await projectCall(window.ade.ai.updateConfig({
        localProviders: {
          [provider]: {
            enabled: draft.enabled,
            endpoint: draft.endpoint.trim(),
            autoDetect: draft.autoDetect,
            preferredModelId: draft.preferredModelId.trim() || null,
          },
        } as AiConfig["localProviders"],
      }, requirePin(projectPin)));
      invalidateAiDiscoveryCache();
      showToast({ tone: "success", title: `${LOCAL_PROVIDER_LABELS[provider]} settings saved` });
      setEditingLocalProvider(null);
      await refreshStatus({ force: true });
    } catch (err) {
      toastActionError("Couldn't save settings", err);
    } finally {
      setSavingLocalProvider(null);
    }
  }, [projectCall, projectPin, localProviderDrafts, refreshStatus]);

  const disabledProviders = useMemo(
    () => new Set((projectConfigSnapshot?.effective.ai?.disabledProviders ?? []).map((id) => id.toLowerCase())),
    [projectConfigSnapshot],
  );

  const setProviderDisabled = useCallback(async (
    provider: SettingsProviderId,
    disabled: boolean,
  ) => {
    const descriptor = providerDescriptor(provider);
    setSavingDisabledFor(provider);
    try {
      // The whole authoritative list, not a delta: `mergeAiConfig` replaces
      // this field, so a patch carrying only the change could never re-enable
      // anything.
      await projectCall(window.ade.ai.updateConfig({
        disabledProviders: toggleDisabledProvider(
          projectConfigSnapshot?.effective.ai ?? null,
          provider,
          disabled,
        ),
      } as Partial<AiConfig>, requirePin(projectPin)));
      invalidateAiDiscoveryCache();
      showToast({ tone: "success", title: `${descriptor?.label ?? provider} ${disabled ? "disabled" : "enabled"}` });
      await refreshStatus({ force: false, silent: true });
      // The project's copy owns the switch, and its chats' model lists drop or
      // regain the provider.
      void refreshRuntimeCatalogsForMachine(projectPin);
    } catch (err) {
      toastActionError("Couldn't update the provider", err);
    } finally {
      setSavingDisabledFor(null);
    }
  }, [projectCall, projectPin, projectConfigSnapshot, refreshStatus]);

  const loadAcpDiagnostics = useCallback(async (provider: AcpSettingsProviderId) => {
    const read = window.ade.ai.acpProviderDiagnostics;
    if (!isAdeAvailable(read)) return;
    setAcpDiagnosticsBusy(provider);
    try {
      const result = await read({ provider }, pin);
      setAcpDiagnostics((prev) => ({ ...prev, [provider]: result }));
      setAcpDiagnosticsError((prev) => {
        const next = { ...prev };
        delete next[provider];
        return next;
      });
    } catch (err) {
      setAcpDiagnosticsError((prev) => ({
        ...prev,
        [provider]: plainErrorText(err, `${BRAND.NAME} couldn't read the diagnostics.`),
      }));
    } finally {
      setAcpDiagnosticsBusy((current) => (current === provider ? null : current));
    }
  }, [pin]);

  const runAcpDoctor = useCallback(async (provider: AcpSettingsProviderId) => {
    // The person's own action (`ai.runAcpProviderDoctor`): it wakes a sleeping
    // cloud computer, which the page-open read (a background write) never does.
    const runDoctor = window.ade.ai.runAcpProviderDoctor;
    const read = window.ade.ai.acpProviderDiagnostics;
    if (!isAdeAvailable(runDoctor) && !isAdeAvailable(read)) {
      setAcpDiagnosticsError((prev) => ({ ...prev, [provider]: "This window cannot run provider diagnostics." }));
      return;
    }
    setAcpDoctorBusy(provider);
    try {
      let result;
      if (isAdeAvailable(runDoctor)) {
        try {
          result = await runDoctor({ provider }, pin);
        } catch (error) {
          // A machine on an older ADE has no `runAcpProviderDoctor`: the old
          // doctor run still works there (it just doesn't wake a sleeping one).
          // Only the runtime's own "no such action" answer for this one action
          // (`Action 'ai.runAcpProviderDoctor' is not callable.`, `Unknown ADE action: …`).
          const message = error instanceof Error ? error.message : String(error);
          const unknownAction = message.includes("ai.runAcpProviderDoctor")
            && (isUnsupportedAdeActionError(error) || isUnknownAdeActionMessage(message));
          if (!isAdeAvailable(read) || !unknownAction) throw error;
          console.warn("[providers] doctor fell back to the older diagnostics action", { provider, message });
          result = await read({ provider, runDoctor: true }, pin);
        }
      } else {
        result = await read!({ provider, runDoctor: true }, pin);
      }
      setAcpDiagnostics((prev) => ({ ...prev, [provider]: result }));
      setAcpDiagnosticsError((prev) => {
        const next = { ...prev };
        delete next[provider];
        return next;
      });
    } catch (err) {
      setAcpDiagnosticsError((prev) => ({
        ...prev,
        [provider]: plainErrorText(err, `${BRAND.NAME} couldn't run the diagnostics.`),
      }));
    } finally {
      setAcpDoctorBusy((current) => (current === provider ? null : current));
    }
  }, [pin]);

  const openSignIn = useCallback((provider: SettingsProviderId) => {
    if (isAgentCliLoginProvider(provider) && agentCliSignInSupported()) {
      setSignInRequest({
        kind: "cli",
        provider,
        // The account the machine named before this sign-in, if it names one.
        expectedAccount: status?.providerConnections?.[provider]?.accountEmail ?? null,
      });
      return;
    }
    if (providerSignIn(provider)) setSignInRequest({ kind: "terminal", provider });
  }, [status?.providerConnections]);

  // Runs only on a click (Re-check) or right after a sign-in, never on a
  // timer: the check can start the provider's CLI or agent.
  const verifySignIn = useCallback(async (provider: SettingsProviderId): Promise<AiProviderSignInCheck> => {
    setSignInCheckBusy(provider);
    try {
      const check = await checkProviderSignIn(provider, pin);
      setSignInChecks((prev) => ({ ...prev, [provider]: check }));
      await refreshStatus({ force: true, silent: true, refreshProvider: provider });
      return check;
    } finally {
      setSignInCheckBusy((current) => (current === provider ? null : current));
    }
  }, [pin, refreshStatus]);

  // No OpenCode catalog cached yet (first run, or a cache from an older
  // layout): the provider list is only the fallback names until OpenCode's
  // server is asked once. That starts a server, so only its page asks.
  const openCodeColdProbeRef = useRef(false);
  const openCodePageOpen = selectedProviderId === "opencode";
  const openCodeCatalogCold = Boolean(status?.opencodeBinaryInstalled && !status.opencodeProviders?.length);
  useEffect(() => {
    if (!openCodePageOpen || !openCodeCatalogCold || openCodeColdProbeRef.current) return;
    openCodeColdProbeRef.current = true;
    void refreshStatus({ refreshOpenCodeInventory: true, silent: true }).then(() => loadAuthMethods());
  }, [loadAuthMethods, openCodeCatalogCold, openCodePageOpen, refreshStatus]);

  // What the project's copy saves is read from it: the machine route's status
  // carries the machine scope's own (empty) lists, and a write is a whole
  // list, so it may only be built from the project's.
  const projectConfigLoaded = projectConfigEditable && projectConfigSnapshot != null;
  const viewStatus = useMemo((): AiSettingsStatus | null => {
    if (!status || !projectConfigLoaded || !isMachineScopePin(pin)) return status;
    const ai = projectConfigSnapshot?.effective.ai;
    return { ...status, customProviders: ai?.customProviders ?? [], customModelSlugs: ai?.customModelSlugs ?? [] };
  }, [pin, projectConfigLoaded, projectConfigSnapshot, status]);
  const ctx = useMemo((): ProvidersViewContext => ({
    status: viewStatus,
    projectConfigSnapshot,
    projectConfigEditable: projectConfigLoaded,
    projectPin,
    machineName,
    loading,
    statusLoadError,
    isInitialCheckInFlight,
    storedProviders,
    apiKeySources,
    hasKeyFor,
    verificationByProvider,
    verifyingProvider,
    cursorAuth,
    cursorLoginBusy,
    cursorLoginUrl,
    authMethods,
    authMethodsError,
    openCodeCatalog,
    connectedOpenCodeProviders,
    popularOpenCodeProviders,
    searchableOpenCodeProviders,
    providerSearch,
    refreshingCatalog,
    localRuntimes,
    localProviderDrafts,
    editingLocalProvider,
    savingLocalProvider,
    customModelSlugs,
    savingAdvanced,
    disabledProviders,
    savingDisabledFor,
    acpDiagnostics,
    acpDiagnosticsBusy,
    acpDoctorBusy,
    acpDiagnosticsError,
    signInChecks,
    signInCheckBusy,
    actions: {
      refreshStatus,
      loadAuthMethods,
      setError: (message) => { if (message) showToast({ tone: "error", title: "Something went wrong", message }); },
      deleteApiKey,
      verifyApiKey,
      loginWithCursor,
      logoutCursor,
      cancelCursorLogin,
      setProviderSearch,
      refreshCatalog: handleRefreshCatalog,
      openOpenCodeProviderDetail: openProviderDetail,
      updateLocalProviderDraft,
      beginEditingLocalRuntime,
      cancelEditingLocalRuntime,
      saveLocalProvider,
      setCustomModelSlugs,
      saveCustomModelSlugs,
      setProviderDisabled,
      loadAcpDiagnostics,
      runAcpDoctor,
      openSignIn,
      verifySignIn,
    },
  }), [
    projectConfigLoaded, projectPin, machineName,
    apiKeySources, authMethods, authMethodsError, beginEditingLocalRuntime, cancelCursorLogin,
    cancelEditingLocalRuntime, connectedOpenCodeProviders, cursorAuth, cursorLoginBusy,
    cursorLoginUrl, customModelSlugs, deleteApiKey,
    editingLocalProvider, handleRefreshCatalog, hasKeyFor, isInitialCheckInFlight,
    loadAuthMethods, loading, localProviderDrafts, localRuntimes, loginWithCursor, logoutCursor,
    openCodeCatalog, openProviderDetail, popularOpenCodeProviders,
    projectConfigSnapshot, providerSearch, refreshStatus, refreshingCatalog,
    saveCustomModelSlugs, saveLocalProvider, savingAdvanced,
    savingLocalProvider, searchableOpenCodeProviders,
    viewStatus, statusLoadError, storedProviders, updateLocalProviderDraft,
    verificationByProvider, verifyApiKey, verifyingProvider,
    disabledProviders, savingDisabledFor, setProviderDisabled, acpDiagnostics, acpDiagnosticsBusy,
    acpDoctorBusy, acpDiagnosticsError, loadAcpDiagnostics, runAcpDoctor, openSignIn,
    signInChecks, signInCheckBusy, verifySignIn,
  ]);

  const descriptors = useMemo(() => availableProviderDescriptors(), []);
  const selectedDescriptor = selectedProviderId
    ? descriptors.find((descriptor) => descriptor.id === selectedProviderId) ?? null
    : null;

  // Opening an ACP provider's page is what pays for its CLI facts. Loading them
  // for the grid would spawn four CLIs to draw four tiles.
  const selectedAcpProvider = selectedDescriptor && acpLoginCommand(selectedDescriptor.id)
    ? (selectedDescriptor.id as AcpSettingsProviderId)
    : null;
  // Only a page about one computer shows them.
  useEffect(() => {
    if (!selectedAcpProvider || place === "everywhere") return;
    if (acpDiagnostics[selectedAcpProvider]) return;
    void loadAcpDiagnostics(selectedAcpProvider);
  }, [acpDiagnostics, loadAcpDiagnostics, place, selectedAcpProvider]);

  const Grid = place === "everywhere" ? EverywhereGrid : ProviderGrid;
  const cloudOn = useAdeCloudEnabled();

  const terminalSignIn = signInRequest?.kind === "terminal" ? providerSignIn(signInRequest.provider) : null;

  return (
    // The `ai-providers` anchor lives on the section below. This wrapper is
    // layout only — giving it the id too would put the anchor in the DOM twice.
    <div className={selectedDescriptor ? "ade-pv-detail" : "ade-pv-page"}>
      {error && (
        <AlertBanner tone="error" message={error} onDismiss={() => setError(null)} />
      )}

      {visibleApiKeyStoreNotice && (
        <AlertBanner
          tone={visibleApiKeyStoreNotice.tone}
          message={visibleApiKeyStoreNotice.message}
          onDismiss={() => setDismissedApiKeyStoreWarning(visibleApiKeyStoreNotice.message)}
        />
      )}

      {selectedDescriptor ? (
        <div id={`ai-provider-${selectedDescriptor.id}`}>
          <ProviderDetailPage
            descriptor={selectedDescriptor}
            ctx={ctx}
          />
        </div>
      ) : (
        <section className="ade-pvl" id="ai-providers" data-settings-anchor="ai-providers" data-settings-group="Connections">
          <header className="ade-pvl-head">
            <span className="ade-pvl-summary">
              {place === "everywhere" ? "Your accounts, on every computer" : providerSummary(descriptors, ctx)}
            </span>
            <label className="ade-pv-usage-toggle">
              Show usage in header
              <SettingsToggle
                label="Show usage in header"
                checked={usageHeaderPreferences.showInHeader}
                onChange={(next) => setUsageHeaderVisible(next)}
              />
            </label>
          </header>
          <Grid
            descriptors={descriptors}
            ctx={ctx}
            accountCounts={accountCounts as Partial<Record<string, number>>}
            onOpen={selectProvider}
          />
          {cloudOn && (place === "everywhere" || place === "only") ? <AdeCloudEntry /> : null}
        </section>
      )}

      {selectedDescriptor ? null : <CustomProvidersSection status={status} storedProviders={storedProviders} />}

      {signInRequest?.kind === "cli" ? (
        <CliSignInSheet
          provider={signInRequest.provider}
          providerLabel={providerDescriptor(signInRequest.provider)?.label ?? signInRequest.provider}
          pin={pin}
          isThisMachine={isThisMachine}
          machineName={machineName}
          expectedAccount={signInRequest.expectedAccount}
          onClose={(changed, signedIn) => {
            const provider = signInRequest.provider;
            setSignInRequest(null);
            if (!changed) return;
            // The "login changed" path and the provider's own check, or only a fresh read.
            void (signedIn ? verifySignIn(provider) : refreshStatus({ force: true, silent: true, refreshProvider: provider }));
          }}
        />
      ) : null}

      {signInRequest?.kind === "terminal" && terminalSignIn ? (
        <TerminalSignInSheet
          pin={pin}
          isThisMachine={isThisMachine}
          machineName={machineName}
          providerId={signInRequest.provider}
          providerLabel={terminalSignIn.label}
          command={terminalSignIn.command}
          toolType={terminalSignIn.toolType}
          onClose={() => {
            setSignInRequest(null);
            void refreshStatus({ force: true, silent: true });
          }}
          onSignedIn={() => {
            showToast({ tone: "success", title: `Signed in to ${terminalSignIn.label}` });
            // The "login changed" path, then the provider's own check.
            void verifySignIn(signInRequest.provider);
          }}
          checkSignedIn={async () => {
            // Polled while the sheet is open, so only the status read, which
            // reads the saved login off disk. `authAvailable` is the credential
            // the login just wrote: the moment worth closing on.
            const next = await window.ade.ai.getStatus({ force: true }, pin).catch(() => null);
            const key = connectionKeyFor(signInRequest.provider);
            return key !== null && next?.providerConnections?.[key]?.authAvailable === true;
          }}
        />
      ) : null}

      {detailProvider ? (
        <OpenCodeProviderDetailModal
          provider={detailProvider}
          signInVia={detailSignInVia}
          keySource={apiKeySources.get(detailProvider.id)
            ?? (storedProviders.includes(detailProvider.id) ? "store" : detailProvider.credentialSource)}
          verification={verificationByProvider[detailProvider.id]}
          verifying={verifyingProvider === detailProvider.id}
          authMethodsError={authMethodsError}
          onClose={() => setDetailProviderId(null)}
          onConnected={() => void handleSubscriptionConnected(detailProvider.id, detailProvider.name)}
          onRetryAuthMethods={() => void loadAuthMethods()}
          onSaveKey={async (key) => {
            const result = await window.ade.ai.setOpencodeProviderKey({ providerId: detailProvider.id, key }, pin);
            if (!result.ok) throw new Error(result.error || "OpenCode rejected the provider key.");
            invalidateAiDiscoveryCache();
            setVerificationByProvider((prev) => {
              const next = { ...prev };
              delete next[detailProvider.id];
              return next;
            });
            showToast({ tone: "success", title: `${detailProvider.name} key saved` });
            await refreshStatus({ force: true, refreshOpenCodeInventory: true });
          }}
          onDeleteKey={async () => {
            await deleteApiKey(detailProvider.id, { alsoOpenCode: true });
          }}
          onVerifyKey={async () => {
            await verifyApiKey(detailProvider.id);
          }}
        />
      ) : null}
    </div>
  );
}
