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
  pinnedToolLastFailure,
  pinnedToolNeedsFetch,
  prefetchPinnedTool,
} from "../../../../../ade-cli/src/services/tools/onDemand";
import { infoTools, warnTools } from "../../../../../ade-cli/src/services/tools/toolsLog";
import { getMuseBinaryStatus, startMuseBinaryFetch } from "../ai/museExecutable";
import { MUSE_CREDENTIAL_PROVIDER } from "../ai/museAuth";
import { ANTIGRAVITY_AGENT_PLATFORM_KEY_CREDENTIAL, ANTIGRAVITY_GEMINI_KEY_CREDENTIAL } from "../ai/antigravityAuth";
import { pinnedToolsForLaunch } from "../ai/pinnedProviderTools";
import { onProviderLoginChanged } from "../ai/providerLoginChanged";
import { prefetchPolicy, selectDemandedAgentTools, type AgentToolDemand } from "./agentToolDemand";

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
  /** The launch rule's signs of use (`selectDemandedAgentTools`: disk, env and PATH). */
  selectDemand?: (pinned: readonly string[]) => AgentToolDemand;
  /**
   * True when `tool` is missing here and this process would download it now.
   * `retryFailed` false: a tool whose last download failed waits for a use
   * or a Retry instead.
   */
  needsFetch?: (tool: string, retryFailed: boolean) => boolean;
  /** Start (or join) the download; never awaited. */
  start?: (tool: string) => void;
};

export type AgentToolSignInFetch = {
  request(request: SignInFetchRequest): void;
};

function defaultNeedsFetch(tool: string, retryFailed: boolean): boolean {
  if (!pinnedToolNeedsFetch(tool)) return false;
  if (!retryFailed && pinnedToolLastFailure(tool)) return false;
  // Muse keeps its own tracker; a failed Muse download waits for a Retry.
  return tool !== MUSE_TOOL_NAME || getMuseBinaryStatus().state === "missing";
}

function defaultStart(tool: string): void {
  if (tool === MUSE_TOOL_NAME) {
    // Muse's chat and status read Muse's own fetch, so the download goes there.
    startMuseBinaryFetch();
    return;
  }
  // Resolves to the failure (kept for the status and the backoff) or null.
  void prefetchPinnedTool(tool);
}

export function createAgentToolSignInFetch(deps: AgentToolSignInFetchDeps = {}): AgentToolSignInFetch {
  const listPinned = deps.listPinned ?? (() => loadToolsManifest().tools.map((tool) => tool.name));
  const toolsForProvider = (provider: string) => pinnedToolsForLaunch("chat", provider);
  const needsFetch = deps.needsFetch ?? defaultNeedsFetch;
  const start = deps.start ?? defaultStart;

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
        ? new Set((deps.selectDemand ?? ((tools: readonly string[]) => selectDemandedAgentTools(tools, { env })))(pinned).fetch)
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
      }
      ensureScheduled();
    },
  };
}

let shared: AgentToolSignInFetch | null = null;
let listening = false;

function sharedFetch(): AgentToolSignInFetch {
  shared ??= createAgentToolSignInFetch();
  return shared;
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
