/**
 * Download a provider's pinned tool when a sign-in to it shows up on this
 * machine, without waiting for the next launch.
 *
 * Launch and `ade serve` pick the tools a machine fetches by itself
 * (`agentToolDemand.ts`), once. A sign-in that arrives later (a `copilot
 * login` in a terminal, a carried sign-in, a key saved in Settings) used to
 * leave its tool missing until the app or the brain restarted, and providers
 * whose model list comes from their own runtime (Copilot, the ACP agents,
 * Droid, Pi) listed nothing meanwhile.
 *
 * Three moments that already happen ask for a check here, in the brain that
 * owns the machine's tools cache (desktop and `ade serve` alike):
 *   - a login change (`noteProviderLoginChanged`): that provider's tool;
 *   - a key saved for a provider that runs its own agent (`savedKeyAgentProvider`):
 *     that provider's tool, the key being the sign;
 *   - a status read: every pinned tool, at most once per `SCAN_INTERVAL_MS`,
 *     because a sign-in made outside DAEX is only seen on disk.
 * There is no timer loop: each check runs once, a moment after its request.
 *
 * A fourth moment is an ask, not a sign: a client asks this machine for one
 * provider's models (the picker opening that provider's page, Settings
 * opening its page: `askForModels`). That provider's missing tool starts at
 * once, so the page can say it is being set up and fill itself in when the
 * download lands, instead of waiting for a chat no one can start without a
 * model. It acts under every `ADE_TOOLS_PREFETCH` policy, because the ask
 * names one provider: on an ADE Cloud computer, where every sign-in was copied,
 * it fetches only the one the person opened. It still needs that provider's
 * sign of use (its login landed here, its key, its CLI), so browsing a page
 * of a provider that is not set up downloads nothing; never retries a failed
 * download (the page shows the failure and its Retry); and a sign-in that
 * lands alone on such a computer still waits for the ask or the first use.
 * An ask turned away for no sign of use is answered again when that
 * provider's sign-in or key lands within `ASK_ANSWERED_ON_SIGN_MS` (the
 * person opened the page, then signed in from it), under every policy.
 *
 * A check fetches only a tool that is missing here and that the machine shows
 * signs of using (`selectDemandedAgentTools`, the launch rule), or whose key
 * was just saved. It honours `ADE_DISABLE_TOOLS_FETCH`, the process's own
 * fetch switch (`pinnedToolFetchAllowed`), the backoff after a failed
 * download, and `ADE_TOOLS_PREFETCH`: only the default `signals` policy acts,
 * because an ADE Cloud computer (`used`) has every sign-in copied onto it.
 * Downloads go through the shared tracker (`prefetchPinnedTool`), so a chat
 * that needs the tool meanwhile joins the same download, and never record a
 * use. Never blocks a caller and never throws.
 */
import { loadToolsManifest } from "../../../../../ade-cli/src/services/tools/manifest";
import { MUSE_TOOL_NAME } from "../../../../../ade-cli/src/services/tools/muse";
import {
  pinnedToolFetchInFlight,
  pinnedToolLastFailure,
  pinnedToolNeedsFetch,
  prefetchPinnedTool,
} from "../../../../../ade-cli/src/services/tools/onDemand";
import { infoTools, warnTools } from "../../../../../ade-cli/src/services/tools/toolsLog";
import { getMuseBinaryStatus, startMuseBinaryFetch } from "../ai/museExecutable";
import { MUSE_CREDENTIAL_PROVIDER } from "../ai/museAuth";
import { ANTIGRAVITY_AGENT_PLATFORM_KEY_CREDENTIAL, ANTIGRAVITY_GEMINI_KEY_CREDENTIAL } from "../ai/antigravityAuth";
import { pinnedToolsForLaunch } from "../ai/pinnedProviderTools";
import { listStoredProviders } from "../ai/apiKeyStore";
import { noteProviderModelsChanged, onProviderLoginChanged } from "../ai/providerLoginChanged";
import { prefetchPolicy, selectDemandedAgentTools, type AgentToolDemand } from "./agentToolDemand";
import { MODEL_CATALOG_REFRESH_PROVIDERS } from "../../../shared/types/chat";

type SignInFetchReason = "status-read" | "login-changed" | "saved-key";

type SignInFetchRequest =
  | { reason: "status-read" }
  | { reason: "login-changed" | "saved-key"; provider: string };

/** A burst of requests (a carried sign-in pass changes several providers) becomes one check. */
const DEBOUNCE_MS = 1_000;
/** Status reads run every few seconds on an open picker; the disk check runs at most this often. */
const SCAN_INTERVAL_MS = 30_000;

/**
 * Keys saved in DAEX's store that a provider's own agent reads, by the store's
 * provider name. Every other key runs on OpenCode (`storeApiKey`), and a
 * Cursor key runs on the Cursor SDK that ships with DAEX.
 */
const SAVED_KEY_AGENT_PROVIDERS: Readonly<Record<string, string>> = {
  [MUSE_CREDENTIAL_PROVIDER]: "muse",
  "devin-cli": "devin",
  [ANTIGRAVITY_GEMINI_KEY_CREDENTIAL]: "antigravity",
  [ANTIGRAVITY_AGENT_PLATFORM_KEY_CREDENTIAL]: "antigravity",
};

/** The machine reads and the download this check runs on: the manifest, disk and PATH, the tools cache, the network. */
export type AgentToolSignInFetchDeps = {
  env?: NodeJS.ProcessEnv;
  listPinned?: () => string[];
  /**
   * The launch rule's signs of use (`selectDemandedAgentTools`: disk, env and
   * PATH). `signals`: read the signs whatever `ADE_TOOLS_PREFETCH` says (an ask).
   */
  selectDemand?: (pinned: readonly string[], options?: { signals?: boolean }) => AgentToolDemand;
  /**
   * True when `tool` is missing here and this process would download it now.
   * `retryFailed` false: a tool whose last download failed waits for a use
   * or a Retry instead.
   */
  needsFetch?: (tool: string, retryFailed: boolean) => boolean;
  /** Start (or join) the download; never awaited. */
  start?: (tool: string) => void;
  /** True when a key saved in DAEX is a sign-in to `provider`'s own agent (`SAVED_KEY_AGENT_PROVIDERS`). */
  hasSavedAgentKey?: (provider: string) => boolean;
};

/** A key saved in DAEX that `provider`'s own agent reads (Muse, Devin, Antigravity). */
function defaultHasSavedAgentKey(provider: string): boolean {
  try {
    const stored = new Set(listStoredProviders().map((name) => name.trim().toLowerCase()));
    return Object.entries(SAVED_KEY_AGENT_PROVIDERS).some(([key, agent]) => agent === provider && stored.has(key));
  } catch {
    // No key store in this process (or not open yet): no saved key to count.
    return false;
  }
}

export type AgentToolSignInFetch = {
  request(request: SignInFetchRequest): void;
  /**
   * A client asked this machine for `provider`'s models (a refresh provider
   * id: `ollama` and `lmstudio` run on OpenCode). Starts that provider's
   * missing tool now, when the machine shows a sign of using it; `kind: "cli"`
   * for a terminal's picker (Cursor's CLI). Returns the tools it started.
   * Synchronous, so a status read right after it sees the download.
   */
  askForModels(provider: string, options?: { kind?: "chat" | "cli" }): string[];
};

/** Model-list providers whose models run on another provider's tool. */
const MODELS_TOOL_PROVIDER: Readonly<Record<string, string>> = {
  ollama: "opencode",
  lmstudio: "opencode",
};

/** An ask that found no sign of use is not checked again for this long (a picker re-reads often). */
const NO_SIGN_RECHECK_MS = 30_000;
/** A sign-in or key that lands this soon after an ask it would have answered starts that ask's download. */
const ASK_ANSWERED_ON_SIGN_MS = 15 * 60_000;

function defaultNeedsFetch(tool: string, retryFailed: boolean): boolean {
  // Already downloading: nothing to start (a second start would only join it).
  if (pinnedToolFetchInFlight(tool)) return false;
  if (!pinnedToolNeedsFetch(tool)) return false;
  if (!retryFailed && pinnedToolLastFailure(tool)) return false;
  // Muse keeps its own tracker; a failed Muse download waits for a Retry.
  return tool !== MUSE_TOOL_NAME || getMuseBinaryStatus().state === "missing";
}

/** The provider whose model list a pinned tool's landing can change, where its name is not the provider's. */
const TOOL_MODELS_PROVIDER: Readonly<Record<string, string>> = {
  "claude-code": "claude",
  "cursor-cli": "cursor",
  "copilot-cli": "copilot",
  node: "pi",
};

function defaultStart(tool: string): void {
  if (tool === MUSE_TOOL_NAME) {
    // Muse's chat and status read Muse's own fetch, so the download goes there.
    startMuseBinaryFetch();
    return;
  }
  // Resolves to the failure (kept for the status and the backoff) or null.
  // A landing marks that provider's models old here, so the next catalog
  // read from any client (the picker's own re-read, the phone) lists them
  // instead of the empty answer the missing agent gave.
  void prefetchPinnedTool(tool)?.then((error) => {
    if (!error) noteProviderModelsChanged(TOOL_MODELS_PROVIDER[tool] ?? tool);
  });
}

export function createAgentToolSignInFetch(deps: AgentToolSignInFetchDeps = {}): AgentToolSignInFetch {
  const listPinned = deps.listPinned ?? (() => loadToolsManifest().tools.map((tool) => tool.name));
  const toolsForProvider = (provider: string) => pinnedToolsForLaunch("chat", provider);
  const needsFetch = deps.needsFetch ?? defaultNeedsFetch;
  const start = deps.start ?? defaultStart;
  const hasSavedAgentKey = deps.hasSavedAgentKey ?? defaultHasSavedAgentKey;
  const selectDemand = (tools: readonly string[], env: NodeJS.ProcessEnv, options?: { signals?: boolean }): AgentToolDemand =>
    deps.selectDemand
      ? deps.selectDemand(tools, options)
      : selectDemandedAgentTools(tools, { env: options?.signals ? { ...env, ADE_TOOLS_PREFETCH: "signals" } : env });
  /** When an ask last found no sign of use, by tool, and the ask it was. */
  const noSignAt = new Map<string, { at: number; provider: string; kind: "chat" | "cli" }>();

  let scheduled = false;
  let scanAll = false;
  let lastScanRequestAt = Number.NEGATIVE_INFINITY;
  /** Providers whose login changed: their tools, if the machine shows signs of using them. */
  const changed = new Set<string>();
  /** Providers whose key was just saved: their tools, the key being the sign. */
  const keyed = new Set<string>();

  function run(): void {
    scheduled = false;
    const all = scanAll;
    const changedProviders = [...changed];
    const keyedProviders = [...keyed];
    scanAll = false;
    changed.clear();
    keyed.clear();
    const env = deps.env ?? process.env;
    if (env.ADE_DISABLE_TOOLS_FETCH === "1" || prefetchPolicy(env) !== "signals") return;
    try {
      const pinned = listPinned();
      const pinnedSet = new Set(pinned);
      const keyedTools = new Set(keyedProviders.flatMap(toolsForProvider).filter((tool) => pinnedSet.has(tool)));
      // A sign-in or a saved key may be what a failed download lacked, so
      // those retry it. A status-read scan does not: a download that keeps
      // failing would otherwise start again every few minutes while any
      // surface reads the status.
      const signedTools = new Set([...changedProviders.flatMap(toolsForProvider), ...keyedTools].filter((tool) => pinnedSet.has(tool)));
      const candidates = all ? pinned : [...signedTools];
      const missing = candidates.filter((tool) => needsFetch(tool, signedTools.has(tool)));
      if (missing.length === 0) return;
      // The launch rule over every pinned tool, so its OpenCode fallback and
      // the Copilot/GitHub CLI rule read the same as at launch.
      const demanded = missing.some((tool) => !keyedTools.has(tool))
        ? new Set(selectDemand(pinned, env).fetch)
        : new Set<string>();
      const reason: SignInFetchReason = keyedProviders.length ? "saved-key" : changedProviders.length ? "login-changed" : "status-read";
      for (const tool of missing) {
        if (!keyedTools.has(tool) && !demanded.has(tool)) continue;
        infoTools("tools.sign_in_fetch_started", { tool, reason });
        start(tool);
      }
    } catch (error) {
      // A broken manifest or cache read: the tool still downloads on first use.
      warnTools("tools.sign_in_fetch_failed", { message: error instanceof Error ? error.message : String(error) });
    }
  }

  function ensureScheduled(): void {
    if (scheduled) return;
    scheduled = true;
    setTimeout(run, DEBOUNCE_MS).unref?.();
  }

  return {
    askForModels,
    request(request) {
      if (request.reason === "status-read") {
        const at = Date.now();
        if (at - lastScanRequestAt < SCAN_INTERVAL_MS) return;
        lastScanRequestAt = at;
        scanAll = true;
      } else {
        const provider = request.provider.trim().toLowerCase();
        if (!provider) return;
        (request.reason === "saved-key" ? keyed : changed).add(provider);
        answerAsksTurnedAway(provider);
      }
      ensureScheduled();
    },
  };

  /**
   * A sign-in or key for `provider` landed: an ask it turned away for no
   * sign of use (the page the person signed in from) asks again now. On an
   * ADE Cloud computer (`used`) a login change alone fetches nothing, and
   * the page asked only once, so nothing else would.
   */
  function answerAsksTurnedAway(provider: string): void {
    if (!noSignAt.size) return;
    let providerTools: Set<string>;
    try {
      providerTools = new Set(toolsForProvider(provider));
    } catch {
      providerTools = new Set();
    }
    const now = Date.now();
    const asks = new Map<string, Set<"chat" | "cli">>();
    for (const [tool, ask] of noSignAt) {
      if (now - ask.at > ASK_ANSWERED_ON_SIGN_MS) {
        noSignAt.delete(tool);
        continue;
      }
      if (ask.provider !== provider && !providerTools.has(tool)) continue;
      noSignAt.delete(tool);
      const kinds = asks.get(ask.provider) ?? new Set<"chat" | "cli">();
      kinds.add(ask.kind);
      asks.set(ask.provider, kinds);
    }
    for (const [asked, kinds] of asks) {
      for (const kind of kinds) askForModels(asked, { kind });
    }
  }

  function askForModels(provider: string, options?: { kind?: "chat" | "cli" }): string[] {
    const env = deps.env ?? process.env;
    if (env.ADE_DISABLE_TOOLS_FETCH === "1") return [];
    const id = provider.trim().toLowerCase();
    if (!id) return [];
    try {
      const pinnedSet = new Set(listPinned());
      const now = Date.now();
      const candidates = pinnedToolsForLaunch(options?.kind ?? "chat", MODELS_TOOL_PROVIDER[id] ?? id).filter((tool) => {
        if (!pinnedSet.has(tool)) return false;
        const quietSince = noSignAt.get(tool)?.at;
        if (quietSince !== undefined && now - quietSince < NO_SIGN_RECHECK_MS) return false;
        // `false`: a failed download is the page's to show and the person's to retry.
        return needsFetch(tool, false);
      });
      if (candidates.length === 0) return [];
      // Only the asked provider's tools: OpenCode alone reads as wanted
      // (its free models need no sign-in), the rest by their own signs.
      const demanded = new Set(selectDemand(candidates, env, { signals: true }).fetch);
      // A key saved in DAEX is a sign the disk and PATH scan cannot see: the
      // agent reads it from DAEX when it starts (a Devin key with no Devin login).
      const keyed = hasSavedAgentKey(MODELS_TOOL_PROVIDER[id] ?? id);
      const started: string[] = [];
      for (const tool of candidates) {
        if (!keyed && !demanded.has(tool)) {
          noSignAt.set(tool, { at: now, provider: id, kind: options?.kind ?? "chat" });
          continue;
        }
        noSignAt.delete(tool);
        infoTools("tools.sign_in_fetch_started", { tool, reason: "models-asked" });
        start(tool);
        started.push(tool);
      }
      return started;
    } catch (error) {
      warnTools("tools.sign_in_fetch_failed", { message: error instanceof Error ? error.message : String(error) });
      return [];
    }
  }
}

let shared: AgentToolSignInFetch | null = null;
let listening = false;

function sharedFetch(): AgentToolSignInFetch {
  shared ??= createAgentToolSignInFetch();
  return shared;
}

/**
 * A client asked this machine for `provider`'s models: start its missing tool
 * now (see the module doc). Cheap when the tool is there; never throws.
 */
export function requestAgentToolForModels(provider: string, options?: { kind?: "chat" | "cli" }): string[] {
  return sharedFetch().askForModels(provider, options);
}

/**
 * A model catalog read (`chat.modelCatalog`) that names one provider and is
 * not served from the cache is an ask for that provider's models.
 */
export function requestAgentToolForCatalogRead(args: unknown): void {
  if (!args || typeof args !== "object") return;
  const { mode, refreshProvider, cursorSource } = args as { mode?: unknown; refreshProvider?: unknown; cursorSource?: unknown };
  if (mode === "cached" || typeof refreshProvider !== "string") return;
  if (!(MODEL_CATALOG_REFRESH_PROVIDERS as readonly string[]).includes(refreshProvider)) return;
  requestAgentToolForModels(refreshProvider, { kind: refreshProvider === "cursor" && cursorSource === "cli" ? "cli" : "chat" });
}

/** Ask this process for a sign-in check (see the module doc). Cheap; never blocks. */
export function requestAgentToolSignInFetch(request: SignInFetchRequest): void {
  sharedFetch().request(request);
}

/**
 * Call after saving a key under `keyProvider`: a key a provider's own agent
 * reads (Muse, Devin, Antigravity) is a sign-in to it, so its tool downloads
 * now. Any other key runs on OpenCode and asks for nothing here. True when
 * the key was one of those.
 */
export function requestSavedKeyAgentTool(keyProvider: string): boolean {
  const provider = SAVED_KEY_AGENT_PROVIDERS[keyProvider.trim().toLowerCase()];
  if (!provider) return false;
  requestAgentToolSignInFetch({ reason: "saved-key", provider });
  return true;
}

/** Check a provider's tool on every login change on this machine. Once per process. */
export function installAgentToolSignInFetch(): void {
  if (listening) return;
  listening = true;
  onProviderLoginChanged((provider) => requestAgentToolSignInFetch({ reason: "login-changed", provider }));
}
