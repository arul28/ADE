/**
 * Turning "this harness, this source, this model" into a process environment.
 *
 * `shared/harnessRoutes.ts` decides WHICH route a pairing takes (direct to the
 * source's endpoint, or translated through ADE's proxy). This module carries it
 * out: it resolves the source's secret on this machine, and writes the one
 * environment/config shape each harness reads an endpoint from.
 *
 * Rules that shape it:
 *
 * - **A key never reaches the wrong vendor.** A route is built from the
 *   source's own endpoint table; when none is known the launch is refused with a
 *   reason. The old key path handed Claude Code `ANTHROPIC_AUTH_TOKEN=<a
 *   DeepSeek key>` with no base URL, which sent the key to api.anthropic.com.
 * - **Secrets stay in main.** The OpenCode token and stored keys are read here
 *   and only written into a child environment or ADE's private proxy config.
 * - **Every model tier is pinned.** Claude Code calls a "small fast" Haiku
 *   model for titles and background work. On another vendor that model does not
 *   exist, so every tier (and the subagent default) is pointed at the route's
 *   model unless the preset pins a subagent model itself.
 * - **OpenCode Go needs a session header.** Its gateway rejects requests with
 *   no `x-opencode-session`, so every harness that can set a header gets one,
 *   and harnesses that cannot are routed through the proxy, which adds it.
 */

import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import {
  harnessBodyLabel,
  openCodeSourceLabel,
  type HarnessPresetSubscriptionProvider,
  type HarnessPresetBody,
  type HarnessPresetSource,
} from "../../../shared/harnessPresets";
import {
  anthropicBaseWithV1,
  canonicalSourceProvider,
  endpointsForSource,
  isOpenCodeHouseSource,
  KNOWN_SOURCE_ENDPOINTS,
  resolveHarnessRoute,
  sourceModelIdFor,
  stripTrailingV1,
  type HarnessRoute,
  type HarnessSourceSignInKind,
  type RouteEndpoints,
  type RouteProtocol,
} from "../../../shared/harnessRoutes";
import { isSafeIdentifier } from "../../../shared/safeIdentifier";
import type { ApiCredentialSummary } from "../../../shared/types/apiCredentials";
import { getApiCredentialKey, getApiCredentialSummary } from "../ai/apiKeyStore";
import { DEFAULT_API_CREDENTIAL_ID } from "../../../shared/types/apiCredentials";
import {
  readOpenCodeLaunchSecret,
  type OpenCodeLaunchSecret,
} from "../opencode/openCodeCredentials";
import { findPersistedOpenCodeModelDescriptor } from "../opencode/openCodeInventory";
import { getModelData } from "../ai/modelsDevService";
import {
  ensurePrivateDirectory,
  writePrivateFile,
  type PrivateFileSecurityOptions,
} from "../../../../../ade-cli/src/lib/trustedWindowsTools";
import {
  adeUpstreamId,
  adeUpstreamVariantId,
  upsertCliProxyApiUpstream,
} from "../../../../../ade-cli/src/services/proxy/cliProxyApiUpstreams";
import {
  defaultReadProxyEndpoint,
  type ProxyEndpointParts,
  type ProxySubscriptionConnectionUnavailable,
} from "./harnessPresetProxyConnection";
import { readRouteProbe } from "./harnessRouteProbes";
import { droidCustomModelEntry, mirrorUserDroidMcpConfig, userGrokMcpServersToml } from "./harnessPresetConfigHomes";
import {
  codexSubagentConfigTomlLines,
  grokSubagentConfigTomlLines,
  type HarnessSubagentLaunch,
} from "../../../shared/harnessSubagentLaunch";
import { BRAND } from "../../../shared/brand";

/** Header OpenCode Go routes and caches by. */
export const OPENCODE_SESSION_HEADER = "x-opencode-session";
/** Env var a harness reads the per-launch session id from (Codex, Grok). */
export const ROUTE_SESSION_ENV = "ADE_ROUTE_SESSION_ID";
/** Env var a routed launch's bearer token lives in (Codex, Grok). */
export const ROUTE_KEY_ENV = "ADE_PRESET_API_KEY";

/**
 * Why a route could not be built, when the caller can do something about it.
 * Matching on the English message instead would silently stop working the first
 * time the sentence was reworded.
 *
 * - `proxy-not-ready` — the async prepare step starts the proxy and resolves again.
 * - `sign-in-expired` — an OpenCode OAuth token aged out; resolving again reads
 *   the refreshed one.
 * - `preset-not-found` / `preset-unreadable` — this machine does not hold the
 *   saved preset yet. Account settings converge asynchronously, so a preset
 *   saved seconds ago can genuinely miss the first resolve; the next turn must
 *   resolve again instead of pinning "no such preset" for the session.
 */
export type RouteReasonCode =
  | "proxy-not-ready"
  | "sign-in-expired"
  | "preset-not-found"
  | "preset-unreadable";

export type RouteUnsupported = { status: "unsupported"; unsupported: string; reasonCode?: RouteReasonCode };

export type RouteLaunchResult =
  | {
      status: "ready";
      env: Record<string, string>;
      /**
       * The model id the harness must request. A proxied route names the model
       * by its upstream (`ade-opencode-go/glm-5.3`); a Droid route by `custom:`.
       */
      model: string;
      route: HarnessRoute;
      codexConfigHome?: string;
      /** When the source's token stops working (an OpenCode OAuth login). */
      expiresAt?: number;
      /**
       * Set on a proxied route. Any other model id the launch names (Claude's
       * built-in agent pins) must carry it too, or the proxy cannot route it.
       */
      modelPrefix?: string;
      notes?: string[];
    }
  | RouteUnsupported;

/** What the per-harness writer produces, before the route is attached. */
type HarnessEndpointEnv =
  | { status: "ready"; env: Record<string, string>; model: string; codexConfigHome?: string }
  | RouteUnsupported;

export type RouteLaunchDeps = {
  adeHome: string;
  writeConfig?: boolean;
  security?: PrivateFileSecurityOptions;
  getCredentialSummary?: (provider: string, credentialId: string) => ApiCredentialSummary | null;
  getCredentialKey?: (provider: string, credentialId: string) => string | null;
  readOpenCodeSecret?: (providerId: string) => OpenCodeLaunchSecret | null;
  readProxyEndpoint?: () => ProxyEndpointParts | ProxySubscriptionConnectionUnavailable | null;
  now?: () => number;
  /** Stable per-conversation id for OpenCode's session header. */
  sessionId?: string;
};

export type ResolvedRouteSource = {
  sourceProvider: string;
  /**
   * The source's identity for per-source state (probe verdicts, the proxy
   * upstream): the provider plus the credential for a key, since one provider
   * can hold several keys pointing at different endpoints.
   */
  sourceKey: string;
  label: string;
  endpoints: RouteEndpoints;
  token: string;
  /** Epoch ms after which the token is refused; null for a key that never expires. */
  expiresAt: number | null;
  /** OpenCode's house gateway, which needs the session header. */
  needsSessionHeader: boolean;
  /** How the source is signed in, for the route decision. */
  signInKind: HarnessSourceSignInKind | null;
  /** A key carrying its own base URL: a gateway whose model ids are taken exactly as typed. */
  customEndpoint?: boolean;
};

/** Per-source identity for a key or OpenCode source, without reading a secret. */
export function routeSourceKey(source: Extract<HarnessPresetSource, { kind: "key" } | { kind: "opencode" }>): string {
  return source.kind === "key"
    ? `${source.provider.trim().toLowerCase()}:${source.credentialId.trim()}`
    : source.providerId.trim();
}

/**
 * How a key or OpenCode route spells a model for its source: exactly as typed
 * on a key with its own base URL (a gateway), else the source's own id
 * (`sourceModelIdFor`). The same rule `buildRouteLaunch` applies to the main
 * model, without reading a secret, so a caller can spell the rest of a preset's
 * models (its subagents and pins) to match.
 */
export function routeModelSpelling(
  source: Extract<HarnessPresetSource, { kind: "key" } | { kind: "opencode" }>,
  deps: Pick<RouteLaunchDeps, "getCredentialSummary">,
): (model: string) => string {
  const customEndpoint = source.kind === "key"
    && isSafeIdentifier(source.provider.trim())
    && isSafeIdentifier(source.credentialId.trim())
    && Boolean((deps.getCredentialSummary ?? getApiCredentialSummary)(source.provider.trim(), source.credentialId.trim())?.baseUrl?.trim());
  return (model) => (customEndpoint ? model.trim() : sourceModelIdFor(source, model));
}

/** The secret and endpoints behind a key or OpenCode source, on this machine. */
export function resolveRouteSource(
  source: Extract<HarnessPresetSource, { kind: "key" } | { kind: "opencode" }>,
  deps: RouteLaunchDeps,
): ResolvedRouteSource | { unsupported: string; reasonCode?: RouteReasonCode } {
  if (source.kind === "key") {
    const provider = source.provider.trim();
    const credentialId = source.credentialId.trim();
    if (!isSafeIdentifier(provider) || !isSafeIdentifier(credentialId)) {
      return { unsupported: "This preset uses an unsafe credential id; use only letters, digits, dot, underscore, and dash." };
    }
    const credential = (deps.getCredentialSummary ?? getApiCredentialSummary)(provider, credentialId);
    if (!credential) return { unsupported: "The API key this preset uses is not on this machine." };
    const token = (deps.getCredentialKey ?? getApiCredentialKey)(provider, credentialId)?.trim();
    if (!token) return { unsupported: "The API key this preset uses could not be read from this machine's key store." };
    return {
      sourceProvider: provider,
      sourceKey: routeSourceKey(source),
      label: credential.label?.trim() || provider,
      endpoints: endpointsForSource({ provider, baseUrl: credential.baseUrl, protocol: credential.protocol }),
      token,
      expiresAt: null,
      needsSessionHeader: isOpenCodeHouseSource(provider),
      signInKind: "key",
      ...(credential.baseUrl?.trim() ? { customEndpoint: true } : {}),
    };
  }
  const providerId = source.providerId.trim();
  if (!isSafeIdentifier(providerId)) {
    return { unsupported: "This preset names an unsafe OpenCode provider id." };
  }
  const name = openCodeSourceLabel(providerId);
  // OpenCode's own login first; else the provider's key in ADE's key store. That key
  // reaches every computer through the account, so a route saved on one works on all.
  const storedKey = () => (deps.getCredentialKey ?? getApiCredentialKey)(providerId, DEFAULT_API_CREDENTIAL_ID)?.trim() || null;
  const secret = (deps.readOpenCodeSecret ?? readOpenCodeLaunchSecret)(providerId)
    ?? ((key) => (key ? { token: key, expiresAt: null, orgId: null, methodType: "key" as const } : null))(storedKey());
  if (!secret) {
    return { unsupported: `${name} is not signed in to OpenCode on this machine. Sign in under Providers › OpenCode.` };
  }
  const now = deps.now?.() ?? Date.now();
  if (secret.expiresAt !== null && secret.expiresAt <= now) {
    return {
      unsupported: `The ${name} sign-in expired. Open an OpenCode chat once so OpenCode refreshes it, or sign in again under Providers › OpenCode.`,
      reasonCode: "sign-in-expired",
    };
  }
  return {
    sourceProvider: providerId,
    sourceKey: routeSourceKey(source),
    label: name,
    endpoints: KNOWN_SOURCE_ENDPOINTS[canonicalSourceProvider(providerId)] ?? {},
    token: secret.token,
    expiresAt: secret.expiresAt,
    needsSessionHeader: isOpenCodeHouseSource(providerId),
    signInKind: secret.methodType,
  };
}

export type RouteModelLimits = { contextWindow?: number; maxOutputTokens?: number };

/** The provider id a routed Pi launch files its endpoint under in `models.json`. */
export const PI_ROUTE_PROVIDER_ID = "ade";
/** The provider id a routed Kimi launch files its endpoint under in `config.toml`. */
const KIMI_ROUTE_PROVIDER_ID = "ade";

/** Each harness's name for the wire protocol a route speaks. */
const KIMI_PROVIDER_TYPES: Record<RouteProtocol, string> = {
  anthropic: "anthropic",
  "openai-responses": "openai_responses",
  "openai-chat": "openai",
};
const PI_PROVIDER_APIS: Record<RouteProtocol, string> = {
  anthropic: "anthropic-messages",
  "openai-responses": "openai-responses",
  "openai-chat": "openai-completions",
};

/** An Anthropic client adds `/v1` itself; an OpenAI one is given it. */
function vendorBaseUrl(protocol: RouteProtocol, baseUrl: string): string {
  return protocol === "anthropic" ? stripTrailingV1(baseUrl) : baseUrl;
}

/** Context and output limits for a routed model, from whatever ADE has cached. */
export function lookupRouteModelLimits(sourceProvider: string, modelId: string): RouteModelLimits {
  const provider = canonicalSourceProvider(sourceProvider);
  const fromOpenCode = findPersistedOpenCodeModelDescriptor(provider, modelId);
  if (fromOpenCode?.contextWindow || fromOpenCode?.maxOutputTokens) {
    return {
      ...(fromOpenCode.contextWindow ? { contextWindow: fromOpenCode.contextWindow } : {}),
      ...(fromOpenCode.maxOutputTokens ? { maxOutputTokens: fromOpenCode.maxOutputTokens } : {}),
    };
  }
  try {
    const data = getModelData(`${provider}/${modelId}`);
    if (data) {
      return {
        ...(data.contextWindow ? { contextWindow: data.contextWindow } : {}),
        ...(data.maxOutputTokens ? { maxOutputTokens: data.maxOutputTokens } : {}),
      };
    }
  } catch {
    // models.dev not initialized in this process — limits are a nicety.
  }
  return {};
}

/** Harnesses that can attach a per-launch header to every model request. */
const HEADER_CAPABLE: ReadonlySet<HarnessPresetBody> = new Set(["claude", "codex", "grok"]);

/**
 * Where one routed launch goes, after the proxy decision.
 *
 * The proxy entry is written here too: its id names the source, so every
 * launch on that source refreshes the key (an OpenCode token rotates) and adds
 * its model. Returns `unsupported` when the proxy is not running — the async
 * prepare step starts it before a launch; a caller that skipped it gets a
 * reason instead of a request to a dead port.
 */
type ProxyTarget = {
  protocol: RouteProtocol;
  baseUrl: string;
  token: string;
  model: string;
  /** Set on a proxied route: every model the harness names goes through this prefix. */
  modelPrefix?: string;
};

const PROXY_NOT_READY: RouteUnsupported = {
  status: "unsupported",
  unsupported: `${BRAND.NAME}'s proxy is not running. It starts on demand; try the launch again.`,
  reasonCode: "proxy-not-ready",
};

/** The harness side of the proxy: its local endpoint in the harness's protocol. */
function proxyEndpointFor(
  harnessProtocol: RouteProtocol,
  deps: RouteLaunchDeps,
): (ProxyEndpointParts & { baseUrl: string }) | RouteUnsupported {
  const readEndpoint = deps.readProxyEndpoint ?? defaultReadProxyEndpoint(deps.adeHome);
  const endpoint = readEndpoint();
  if (!endpoint || "reason" in endpoint) return PROXY_NOT_READY;
  const root = `http://127.0.0.1:${endpoint.port}`;
  return { ...endpoint, baseUrl: harnessProtocol === "anthropic" ? root : `${root}/v1` };
}

function proxyTarget(args: {
  harness: HarnessPresetBody;
  route: Extract<HarnessRoute, { kind: "proxy" }>;
  source: ResolvedRouteSource;
  model: string;
  /** Further models the launch asks for (a pinned subagent model, built-in agent pins). */
  extraModels: readonly string[];
  limits: RouteModelLimits;
  deps: RouteLaunchDeps;
}): ProxyTarget | RouteUnsupported {
  const endpoint = proxyEndpointFor(args.route.harnessProtocol, args.deps);
  if ("status" in endpoint) return endpoint;
  const headerCapable = HEADER_CAPABLE.has(args.harness);
  // One entry per source — the credential is part of the id, so two keys of
  // one provider never share (or overwrite) an entry — routed by prefix, so
  // two sources serving the same model id never share one either.
  const upstreamId = headerCapable
    ? adeUpstreamId(args.source.sourceKey)
    : adeUpstreamVariantId(adeUpstreamId(args.source.sourceKey), args.harness);
  const headers: Record<string, string> = {};
  if (args.source.needsSessionHeader) {
    // A header-capable harness sends its own per-conversation id and the proxy
    // copies it; one that cannot gets a stable id of its own on a dedicated
    // entry, which Go accepts (it is a routing hint, not an identity).
    headers[OPENCODE_SESSION_HEADER] = headerCapable
      ? "$X-Opencode-Session"
      : `ade-${args.harness}-${args.deps.sessionId ?? randomUUID()}`;
  }
  if (args.deps.writeConfig !== false) {
    try {
      const written = upsertCliProxyApiUpstream(endpoint.configPath, {
        id: upstreamId,
        protocol: args.route.upstreamProtocol,
        baseUrl: args.route.upstreamBaseUrl,
        apiKey: args.source.token,
        headers,
        models: [
          { name: args.model, ...(args.limits.contextWindow ? { contextWindow: args.limits.contextWindow } : {}) },
          ...args.extraModels.filter((name) => name && name !== args.model).map((name) => ({ name })),
        ],
      }, args.deps.security);
      if (!written) return PROXY_NOT_READY;
    } catch (error) {
      return {
        status: "unsupported",
        unsupported: `${BRAND.NAME} could not configure its proxy for this model: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
  }
  return {
    protocol: args.route.harnessProtocol,
    baseUrl: endpoint.baseUrl,
    token: endpoint.apiKey,
    model: `${upstreamId}/${args.model}`,
    modelPrefix: `${upstreamId}/`,
  };
}

/**
 * The whole per-harness endpoint table, in one place.
 *
 * `configHome` is ADE-owned and private to this preset (or ad-hoc route). ADE
 * writes Codex's, Grok's and Droid's config there and never into the user's own
 * `~/.codex`, `~/.grok` or `~/.factory`. Claude Code needs no file at all, so it
 * keeps the user's own config home — their plugins, skills and MCP servers stay
 * — and takes the endpoint from environment variables, which outrank the
 * user's sign-in.
 */
function buildHarnessEndpointEnv(args: {
  harness: HarnessPresetBody;
  protocol: RouteProtocol;
  baseUrl: string;
  token: string;
  model: string;
  label: string;
  sessionHeader: string | null;
  limits: RouteModelLimits;
  subagentModel?: string;
  /**
   * The preset's subagent model and effort, resolved for this launch.
   *
   * Model ids arrive already carrying the route's `modelPrefix`, exactly as
   * `subagentModel` does: the config written below is the harness's, and a
   * proxied model is only reachable under its upstream spelling.
   */
  subagent?: HarnessSubagentLaunch;
  /** A first-party Anthropic endpoint, whose own model tiers exist. */
  firstPartyAnthropic?: boolean;
  configHome: string;
  writeConfig: boolean;
  security: PrivateFileSecurityOptions;
}): HarnessEndpointEnv {
  const { harness, protocol, baseUrl, token, model, limits, subagent } = args;
  switch (harness) {
    case "claude": {
      if (protocol !== "anthropic") break;
      const env: Record<string, string> = {
        ANTHROPIC_BASE_URL: stripTrailingV1(baseUrl),
        ANTHROPIC_AUTH_TOKEN: token,
        // Emptied, never inherited: a shell ANTHROPIC_API_KEY would otherwise
        // ride along as `x-api-key` to a different vendor, and OpenRouter
        // rejects a request that carries both.
        ANTHROPIC_API_KEY: "",
        ANTHROPIC_MODEL: model,
      };
      if (!args.firstPartyAnthropic) {
        // Another vendor has no Haiku/Sonnet/Opus, so every tier Claude Code
        // reaches for (titles, background work, the default subagent) is the
        // route's model unless the preset pins a subagent model itself.
        env.ANTHROPIC_DEFAULT_OPUS_MODEL = model;
        env.ANTHROPIC_DEFAULT_SONNET_MODEL = model;
        env.ANTHROPIC_DEFAULT_HAIKU_MODEL = args.subagentModel ?? model;
        env.ANTHROPIC_SMALL_FAST_MODEL = args.subagentModel ?? model;
        if (!args.subagentModel) env.CLAUDE_CODE_SUBAGENT_MODEL = model;
      }
      // Presets saved before routing kept Claude in a private config home, and
      // Claude files a chat's transcript under `$CLAUDE_CONFIG_DIR/projects`.
      // A home that already holds transcripts stays in use, so those chats
      // still resume; new presets run in the user's own home.
      if (fs.existsSync(path.join(args.configHome, "projects"))) env.CLAUDE_CONFIG_DIR = args.configHome;
      if (limits.contextWindow) env.CLAUDE_CODE_MAX_CONTEXT_TOKENS = String(limits.contextWindow);
      // Since 2.1.323 Claude Code gives a model id it does not know a 1M window
      // (200K before). Another vendor's model with a smaller, unknown window
      // would then fill up and fail every turn instead of compacting.
      else if (!args.firstPartyAnthropic && !/claude/i.test(model)) env.CLAUDE_CODE_DISABLE_1M_CONTEXT = "1";
      if (limits.maxOutputTokens) env.CLAUDE_CODE_MAX_OUTPUT_TOKENS = String(Math.min(limits.maxOutputTokens, 128_000));
      if (args.sessionHeader) env.ANTHROPIC_CUSTOM_HEADERS = `${OPENCODE_SESSION_HEADER}: ${args.sessionHeader}`;
      return { status: "ready", env, model };
    }
    case "codex": {
      if (protocol !== "openai-responses") break;
      const env: Record<string, string> = { CODEX_HOME: args.configHome, [ROUTE_KEY_ENV]: token };
      if (args.sessionHeader) env[ROUTE_SESSION_ENV] = args.sessionHeader;
      if (args.writeConfig) {
        ensurePrivateDirectory(args.configHome, args.security);
        writePrivateFile(path.join(args.configHome, "config.toml"), codexRouteConfigToml({
          baseUrl,
          label: args.label,
          sessionHeader: Boolean(args.sessionHeader),
          limits,
          ...(subagent ? { subagent } : {}),
        }), args.security);
      }
      return { status: "ready", env, model, codexConfigHome: args.configHome };
    }
    case "grok": {
      const env: Record<string, string> = { GROK_HOME: args.configHome, [ROUTE_KEY_ENV]: token };
      if (args.sessionHeader) env[ROUTE_SESSION_ENV] = args.sessionHeader;
      if (args.writeConfig) {
        ensurePrivateDirectory(args.configHome, args.security);
        // GROK_HOME moves the whole config, so the user's own MCP servers ride
        // along or they would vanish from routed Grok launches.
        const userMcp = userGrokMcpServersToml();
        writePrivateFile(path.join(args.configHome, "config.toml"), `${grokRouteConfigToml({
          model,
          protocol,
          baseUrl,
          label: args.label,
          sessionHeader: Boolean(args.sessionHeader),
          limits,
          ...(subagent ? { subagent } : {}),
        })}${userMcp ? `\n${userMcp}` : ""}`, args.security);
      }
      return { status: "ready", env, model };
    }
    case "kimi": {
      // Kimi Code reads providers, model aliases and its default model from
      // `config.toml` in KIMI_CODE_HOME (2.3.1's schema: `type` anthropic |
      // openai | openai_responses). An ADE-owned home leaves the user's own
      // `~/.kimi-code` and its login untouched. The launch names the model by
      // its alias `ade/<model>`: ADE passes a Kimi model with a `/` through
      // untouched (`resolveKimiCliModelForLaunch` prefixes any other with
      // `kimi-code/`), and Kimi resolves the alias to the real model id.
      const alias = `${KIMI_ROUTE_PROVIDER_ID}/${model}`;
      if (args.writeConfig) {
        ensurePrivateDirectory(args.configHome, args.security);
        writePrivateFile(path.join(args.configHome, "config.toml"), [
          "# Written by DAEX for a Custom provider. Edits here are overwritten on launch.",
          `default_model = ${tomlString(alias)}`,
          "",
          `[providers.${KIMI_ROUTE_PROVIDER_ID}]`,
          `type = ${tomlString(KIMI_PROVIDER_TYPES[protocol])}`,
          `base_url = ${tomlString(vendorBaseUrl(protocol, baseUrl))}`,
          `api_key = ${tomlString(token)}`,
          "",
          `[models.${tomlString(alias)}]`,
          `provider = ${tomlString(KIMI_ROUTE_PROVIDER_ID)}`,
          `model = ${tomlString(model)}`,
          `max_context_size = ${limits.contextWindow ?? 128_000}`,
          ...(limits.maxOutputTokens ? [`max_output_size = ${limits.maxOutputTokens}`] : []),
          "",
        ].join("\n"), args.security);
      }
      return { status: "ready", env: { KIMI_CODE_HOME: args.configHome }, model: alias };
    }
    case "pi": {
      // Pi reads its providers from `models.json` and its default model from
      // `settings.json`, both in PI_CODING_AGENT_DIR. Pointing that at an
      // ADE-owned folder leaves the user's own `~/.pi/agent` untouched; a Pi
      // chat with no model of its own starts on the default named here.
      if (args.writeConfig) {
        ensurePrivateDirectory(args.configHome, args.security);
        writePrivateFile(path.join(args.configHome, "models.json"), `${JSON.stringify({
          providers: {
            [PI_ROUTE_PROVIDER_ID]: {
              baseUrl: vendorBaseUrl(protocol, baseUrl),
              api: PI_PROVIDER_APIS[protocol],
              apiKey: token,
              models: [{
                id: model,
                name: args.label ? `${model} (${args.label})` : model,
                input: ["text"],
                ...(limits.contextWindow ? { contextWindow: limits.contextWindow } : {}),
                ...(limits.maxOutputTokens ? { maxTokens: limits.maxOutputTokens } : {}),
              }],
            },
          },
        }, null, 2)}\n`, args.security);
        writePrivateFile(path.join(args.configHome, "settings.json"), `${JSON.stringify({
          defaultProvider: PI_ROUTE_PROVIDER_ID,
          defaultModel: model,
        }, null, 2)}\n`, args.security);
      }
      return { status: "ready", env: { PI_CODING_AGENT_DIR: args.configHome }, model };
    }
    case "copilot": {
      // The Copilot runtime's own BYOK switches (`copilot help environment`,
      // CLI 1.0.105): with a provider base URL it skips GitHub's model routing
      // and needs no GitHub sign-in. Read by the SDK runtime behind Copilot
      // chats and by the terminal CLI alike, since both inherit this env.
      const anthropic = protocol === "anthropic";
      return {
        status: "ready",
        env: {
          COPILOT_PROVIDER_BASE_URL: vendorBaseUrl(protocol, baseUrl),
          COPILOT_PROVIDER_TYPE: anthropic ? "anthropic" : "openai",
          COPILOT_PROVIDER_API_KEY: token,
          COPILOT_PROVIDER_WIRE_API: protocol === "openai-responses" ? "responses" : "completions",
          COPILOT_MODEL: model,
          COPILOT_PROVIDER_WIRE_MODEL: model,
          ...(limits.contextWindow ? { COPILOT_PROVIDER_MAX_PROMPT_TOKENS: String(limits.contextWindow) } : {}),
          ...(limits.maxOutputTokens ? { COPILOT_PROVIDER_MAX_OUTPUT_TOKENS: String(limits.maxOutputTokens) } : {}),
        },
        model,
      };
    }
    case "qwen": {
      if (protocol !== "openai-chat") break;
      return {
        status: "ready",
        env: { OPENAI_API_KEY: token, OPENAI_BASE_URL: baseUrl, OPENAI_MODEL: model },
        model,
      };
    }
    case "droid": {
      if (protocol !== "anthropic" && protocol !== "openai-chat") break;
      if (args.writeConfig) {
        ensurePrivateDirectory(path.join(args.configHome, ".factory"), args.security);
        writePrivateFile(
          path.join(args.configHome, ".factory", "settings.json"),
          `${JSON.stringify({
            customModels: [droidCustomModelEntry({
              model,
              protocol,
              baseUrl,
              apiKey: token,
              maxOutputTokens: Math.min(limits.maxOutputTokens ?? 32_000, 128_000),
            })],
          }, null, 2)}\n`,
          args.security,
        );
        mirrorUserDroidMcpConfig(args.configHome, args.security);
      }
      return {
        status: "ready",
        env: { FACTORY_HOME_OVERRIDE: args.configHome, FACTORY_API_KEY: token },
        model: `custom:${model}`,
      };
    }
    default:
      break;
  }
  return {
    status: "unsupported",
    unsupported: `${harness} cannot be pointed at a ${protocol} endpoint.`,
  };
}

function tomlString(value: string): string {
  return JSON.stringify(value);
}

export function codexRouteConfigToml(args: {
  baseUrl: string;
  label: string;
  sessionHeader: boolean;
  limits: RouteModelLimits;
  subagent?: HarnessSubagentLaunch;
}): string {
  const lines = [
    "# Written by DAEX for a routed launch. Edits here are overwritten on launch.",
    "# DAEX never writes to ~/.codex/config.toml; CODEX_HOME points Codex here.",
    'model_provider = "ade"',
  ];
  if (args.limits.contextWindow) lines.push(`model_context_window = ${Math.floor(args.limits.contextWindow)}`);
  if (args.limits.maxOutputTokens) lines.push(`model_max_output_tokens = ${Math.floor(args.limits.maxOutputTokens)}`);
  lines.push(
    "",
    "[model_providers.ade]",
    `name = ${tomlString(args.label || "DAEX")}`,
    `base_url = ${tomlString(args.baseUrl.replace(/\/+$/, ""))}`,
    'wire_api = "responses"',
    `env_key = ${tomlString(ROUTE_KEY_ENV)}`,
  );
  if (args.sessionHeader) {
    lines.push(`env_http_headers = { ${tomlString(OPENCODE_SESSION_HEADER)} = ${tomlString(ROUTE_SESSION_ENV)} }`);
  }
  lines.push(...codexSubagentConfigTomlLines(args.subagent));
  lines.push("");
  return lines.join("\n");
}

const GROK_BACKENDS: Record<RouteProtocol, string> = {
  anthropic: "messages",
  "openai-chat": "chat_completions",
  "openai-responses": "responses",
};

export function grokRouteConfigToml(args: {
  model: string;
  protocol: RouteProtocol;
  baseUrl: string;
  label: string;
  sessionHeader: boolean;
  limits: RouteModelLimits;
  subagent?: HarnessSubagentLaunch;
}): string {
  const lines = [
    "# Written by DAEX for a routed launch. Edits here are overwritten on launch.",
    "# DAEX never writes to ~/.grok; GROK_HOME points Grok here.",
    "[models]",
    `default = ${tomlString(args.model)}`,
    "",
    `[model.${tomlString(args.model)}]`,
    `model = ${tomlString(args.model)}`,
    `base_url = ${tomlString(args.protocol === "anthropic" ? anthropicBaseWithV1(args.baseUrl) : args.baseUrl)}`,
    `api_backend = ${tomlString(GROK_BACKENDS[args.protocol])}`,
    `name = ${tomlString(`${args.model} (${args.label})`)}`,
    `env_key = ${tomlString(ROUTE_KEY_ENV)}`,
  ];
  if (args.sessionHeader) {
    lines.push(`env_http_headers = { ${tomlString(OPENCODE_SESSION_HEADER)} = ${tomlString(ROUTE_SESSION_ENV)} }`);
  }
  if (args.limits.contextWindow) lines.push(`context_window = ${Math.floor(args.limits.contextWindow)}`);
  if (args.limits.maxOutputTokens) lines.push(`max_completion_tokens = ${Math.floor(args.limits.maxOutputTokens)}`);
  // A subagent model is a model id Grok has to know, and this home defines only
  // the ids ADE writes. Every one a preset names gets its own block on the same
  // endpoint and protocol — the source serves them all the same way.
  for (const name of subagentModelIds(args.subagent)) {
    if (name === args.model) continue;
    lines.push(
      "",
      `[model.${tomlString(name)}]`,
      `model = ${tomlString(name)}`,
      `base_url = ${tomlString(args.protocol === "anthropic" ? anthropicBaseWithV1(args.baseUrl) : args.baseUrl)}`,
      `api_backend = ${tomlString(GROK_BACKENDS[args.protocol])}`,
      `name = ${tomlString(`${name} (${args.label})`)}`,
      `env_key = ${tomlString(ROUTE_KEY_ENV)}`,
    );
    if (args.sessionHeader) {
      lines.push(`env_http_headers = { ${tomlString(OPENCODE_SESSION_HEADER)} = ${tomlString(ROUTE_SESSION_ENV)} }`);
    }
    if (args.limits.contextWindow) lines.push(`context_window = ${Math.floor(args.limits.contextWindow)}`);
    if (args.limits.maxOutputTokens) lines.push(`max_completion_tokens = ${Math.floor(args.limits.maxOutputTokens)}`);
  }
  lines.push(...grokSubagentConfigTomlLines("grok", args.subagent));
  lines.push("");
  return lines.join("\n");
}

/** Every model id a subagent launch names, main-default and per-role pins alike. */
function subagentModelIds(subagent: HarnessSubagentLaunch | undefined): string[] {
  if (!subagent) return [];
  const ids = new Set<string>();
  if (subagent.subagents?.model) ids.add(subagent.subagents.model);
  for (const pin of Object.values(subagent.agents ?? {})) {
    if (pin?.model) ids.add(pin.model);
  }
  return [...ids];
}

/**
 * One routed launch: a key or OpenCode source, on any harness that takes an
 * endpoint. The caller owns the preset bookkeeping (subagent pins, notes);
 * this returns the environment and the model id the harness must request.
 */
export function buildRouteLaunch(args: {
  harness: HarnessPresetBody;
  source: Extract<HarnessPresetSource, { kind: "key" } | { kind: "opencode" }>;
  model: string;
  configHome: string;
  subagentModel?: string;
  /** The preset's subagent model/effort, with the model ids unprefixed. */
  subagent?: HarnessSubagentLaunch;
  /** Claude built-in agent pins, so a proxied route registers them too. */
  pinnedModels?: readonly string[];
  deps: RouteLaunchDeps;
}): RouteLaunchResult {
  const { harness, deps } = args;
  const resolved = resolveRouteSource(args.source, deps);
  if ("unsupported" in resolved) {
    return {
      status: "unsupported",
      unsupported: resolved.unsupported,
      ...(resolved.reasonCode ? { reasonCode: resolved.reasonCode } : {}),
    };
  }
  // The vendor's own API never sees ADE's `openai/` namespace; a gateway
  // (a key with its own base URL) takes its ids exactly as typed.
  const model = resolved.customEndpoint ? args.model.trim() : sourceModelIdFor(args.source, args.model);

  const route = resolveHarnessRoute({
    harness,
    source: args.source,
    modelId: model,
    endpoints: resolved.endpoints,
    probe: readRouteProbe(deps.adeHome, resolved.sourceKey, model),
    ...(resolved.signInKind ? { sourceSignInKind: resolved.signInKind } : {}),
  });
  if (route.kind === "impossible") return { status: "unsupported", unsupported: route.reason };
  if (route.kind === "native") return { status: "unsupported", unsupported: "This source signs its own harness in." };

  const limits = lookupRouteModelLimits(resolved.sourceProvider, model);
  const sessionId = deps.sessionId ?? randomUUID();
  const needsProxyForHeader = resolved.needsSessionHeader && !HEADER_CAPABLE.has(harness);
  let target: ProxyTarget;
  let effectiveRoute: HarnessRoute = route;
  if (route.kind === "proxy" || needsProxyForHeader) {
    const proxyRoute: Extract<HarnessRoute, { kind: "proxy" }> = route.kind === "proxy"
      ? route
      : {
        kind: "proxy",
        harnessProtocol: route.protocol,
        upstreamProtocol: route.protocol,
        upstreamBaseUrl: route.baseUrl,
      };
    const viaProxy = proxyTarget({
      harness,
      route: proxyRoute,
      source: resolved,
      model,
      extraModels: [...(args.subagentModel ? [args.subagentModel] : []), ...(args.pinnedModels ?? [])],
      limits,
      deps: { ...deps, sessionId },
    });
    if ("status" in viaProxy) return viaProxy;
    target = viaProxy;
    effectiveRoute = proxyRoute;
  } else {
    target = { protocol: route.protocol, baseUrl: route.baseUrl, token: resolved.token, model };
  }

  const security = deps.security ?? {};
  const built = buildHarnessEndpointEnv({
    harness,
    protocol: target.protocol,
    baseUrl: target.baseUrl,
    token: target.token,
    model: target.model,
    label: resolved.label,
    sessionHeader: resolved.needsSessionHeader ? `ade-${sessionId}` : null,
    limits,
    firstPartyAnthropic: canonicalSourceProvider(resolved.sourceProvider) === "anthropic"
      && effectiveRoute.kind === "direct",
    ...(args.subagentModel ? { subagentModel: `${target.modelPrefix ?? ""}${args.subagentModel}` } : {}),
    ...(args.subagent ? { subagent: prefixSubagentModels(args.subagent, target.modelPrefix ?? "") } : {}),
    configHome: args.configHome,
    writeConfig: deps.writeConfig !== false,
    security,
  });
  if (built.status === "unsupported") return built;
  return {
    ...built,
    route: effectiveRoute,
    ...(resolved.expiresAt !== null ? { expiresAt: resolved.expiresAt } : {}),
    ...(target.modelPrefix ? { modelPrefix: target.modelPrefix } : {}),
  };
}

/**
 * A Claude or Codex subscription (held by ADE's proxy) in a harness that takes
 * an endpoint of its own shape — Grok, Droid, Qwen. Claude, Codex and OpenCode
 * keep their dedicated subscription path in `harnessPresetLaunch.ts`.
 */
export function buildSubscriptionRouteLaunch(args: {
  harness: HarnessPresetBody;
  provider: HarnessPresetSubscriptionProvider;
  model: string;
  configHome: string;
  /** The proxy login's routing prefix. */
  prefix: string;
  /** The preset's subagent model/effort, with the model ids unprefixed. */
  subagent?: HarnessSubagentLaunch;
  deps: RouteLaunchDeps;
}): RouteLaunchResult {
  const route = resolveHarnessRoute({
    harness: args.harness,
    source: { kind: "subscription", provider: args.provider },
    modelId: args.model,
  });
  if (route.kind !== "proxy") {
    return { status: "unsupported", unsupported: route.kind === "impossible" ? route.reason : "This subscription cannot run here." };
  }
  const endpoint = proxyEndpointFor(route.harnessProtocol, args.deps);
  if ("status" in endpoint) return endpoint;
  const built = buildHarnessEndpointEnv({
    harness: args.harness,
    protocol: route.harnessProtocol,
    baseUrl: endpoint.baseUrl,
    token: endpoint.apiKey,
    model: `${args.prefix}/${args.model.trim()}`,
    label: `${harnessBodyLabel(args.provider)} subscription`,
    sessionHeader: null,
    limits: {},
    ...(args.subagent ? { subagent: prefixSubagentModels(args.subagent, `${args.prefix}/`) } : {}),
    configHome: args.configHome,
    writeConfig: args.deps.writeConfig !== false,
    security: args.deps.security ?? {},
  });
  if (built.status === "unsupported") return built;
  return { ...built, route };
}

/**
 * Every model id in a subagent launch, carrying the route's prefix.
 *
 * A proxied launch reaches a model only under its upstream spelling, so a
 * subagent pinned to one would otherwise be configured with an id the proxy has
 * never heard of. The prefix is empty on a direct route, which makes this a
 * copy.
 */
function prefixSubagentModels(
  subagent: HarnessSubagentLaunch,
  prefix: string,
): HarnessSubagentLaunch {
  if (!prefix) return subagent;
  const agents: NonNullable<HarnessSubagentLaunch["agents"]> = {};
  for (const [key, pin] of Object.entries(subagent.agents ?? {})) {
    if (!pin) continue;
    agents[key as keyof typeof agents] = { ...pin, model: `${prefix}${pin.model}` };
  }
  return {
    ...(subagent.subagents ? { subagents: { ...subagent.subagents, model: `${prefix}${subagent.subagents.model}` } } : {}),
    ...(Object.keys(agents).length ? { agents } : {}),
  };
}
