/**
 * Thin Composio Platform v3 REST + Streamable HTTP MCP client.
 *
 * Holds `COMPOSIO_API_KEY` inside the Worker only — never returned, never
 * logged, never forwarded to clients. Every Tool Router session is created
 * locked down:
 * - `workbench.enable = false` (no remote sandbox / bash execution)
 * - `manage_connections.enable = false` (agents cannot connect/delete behind DAEX)
 * - `multi_account.enable = true` (supports Work + Personal accounts per app)
 * - `toolkits.enable = [...]` (strictly scoped to the caller's allowed apps)
 */

import {
  COMPOSIO_EXCLUDED_TOOLKITS,
  classifyComposioToolTier,
  composioRateTierForSlug,
  type ComposioCatalogEntry,
  type ComposioConnectionStatus,
  type ComposioToolTier,
} from "./contract";

const COMPOSIO_BASE_URL = "https://backend.composio.dev";
const DEFAULT_TIMEOUT_MS = 25_000;

export type ComposioClientEnv = {
  COMPOSIO_API_KEY?: string;
  COMPOSIO_API_BASE_URL?: string;
};

export function composioApiKey(env: ComposioClientEnv): string | null {
  const key = env.COMPOSIO_API_KEY?.trim();
  return key && key.length >= 8 ? key : null;
}

function baseUrl(env: ComposioClientEnv): string {
  return env.COMPOSIO_API_BASE_URL?.trim().replace(/\/+$/, "") || COMPOSIO_BASE_URL;
}

async function composioFetch(
  env: ComposioClientEnv,
  path: string,
  init: {
    method?: string;
    body?: unknown;
    headers?: Record<string, string>;
    timeoutMs?: number;
  } = {},
): Promise<Response> {
  const key = composioApiKey(env);
  if (!key) throw new Error("composio_not_configured");
  const url = path.startsWith("http") ? path : `${baseUrl(env)}${path}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), init.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  try {
    return await fetch(url, {
      method: init.method ?? "GET",
      headers: {
        "x-api-key": key,
        ...(init.body !== undefined ? { "content-type": "application/json" } : {}),
        ...(init.headers ?? {}),
      },
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

export type CreatedComposioSession = {
  sessionId: string;
  mcpUrl: string;
};

export async function createComposioSession(
  env: ComposioClientEnv,
  input: {
    userId: string;
    toolkits: string[];
    readOnly?: boolean;
    requireExplicitAccount?: boolean;
  },
): Promise<CreatedComposioSession> {
  const body: Record<string, unknown> = {
    user_id: input.userId,
    toolkits: { enable: input.toolkits },
    workbench: { enable: false },
    manage_connections: { enable: false },
    multi_account: {
      enable: true,
      max_accounts_per_toolkit: 10,
      require_explicit_selection: Boolean(input.requireExplicitAccount),
    },
    ...(input.readOnly ? { tags: { enable: ["readOnlyHint"] } } : {}),
  };
  const response = await composioFetch(env, "/api/v3/tool_router/session", {
    method: "POST",
    body,
  });
  if (!response.ok) {
    throw new Error(`composio_session_create_failed:${response.status}`);
  }
  const data = await response.json() as {
    session_id?: string;
    mcp?: { url?: string };
  };
  if (!data.session_id || !data.mcp?.url) {
    throw new Error("composio_session_malformed");
  }
  return { sessionId: data.session_id, mcpUrl: data.mcp.url };
}

export type ComposioConnectLinkResult = {
  connectionId: string;
  redirectUrl: string;
};

export async function createComposioConnectLink(
  env: ComposioClientEnv,
  input: {
    userId: string;
    toolkitSlug: string;
    callbackUrl: string;
  },
): Promise<ComposioConnectLinkResult> {
  // Ensure a session exists to mint a managed OAuth link for this toolkit.
  const session = await createComposioSession(env, {
    userId: input.userId,
    toolkits: [input.toolkitSlug],
  });
  const response = await composioFetch(
    env,
    `/api/v3/tool_router/session/${encodeURIComponent(session.sessionId)}/link`,
    {
      method: "POST",
      body: {
        toolkit: input.toolkitSlug,
        callback_url: input.callbackUrl,
      },
    },
  );
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(`composio_link_failed:${response.status}:${text.slice(0, 180)}`);
  }
  const data = await response.json() as {
    connected_account_id?: string;
    redirect_url?: string;
  };
  if (!data.connected_account_id || !data.redirect_url) {
    throw new Error("composio_link_malformed");
  }
  return {
    connectionId: data.connected_account_id,
    redirectUrl: data.redirect_url,
  };
}

export type RemoteComposioAccount = {
  id: string;
  toolkitSlug: string;
  status: ComposioConnectionStatus;
  alias: string | null;
  accountHint: string | null;
};

function mapRemoteStatus(raw: string | undefined): ComposioConnectionStatus {
  const s = (raw ?? "").toUpperCase();
  if (s === "ACTIVE") return "active";
  if (s === "INITIALIZING" || s === "INITIATED" || s === "PENDING") return "initializing";
  if (s === "EXPIRED") return "expired";
  if (s === "REVOKED") return "revoked";
  return "error";
}

function extractAccountHint(item: Record<string, unknown>): string | null {
  const data = item.data && typeof item.data === "object" ? item.data as Record<string, unknown> : null;
  const state = item.state && typeof item.state === "object" ? item.state as Record<string, unknown> : null;
  const val = state?.val && typeof state.val === "object" ? state.val as Record<string, unknown> : null;
  for (const candidate of [
    data?.email,
    data?.user_email,
    data?.username,
    data?.name,
    data?.team_name,
    data?.workspace_name,
    val?.email,
    val?.username,
  ]) {
    if (typeof candidate === "string" && candidate.trim()) return candidate.trim().slice(0, 120);
  }
  return null;
}

const MAX_REMOTE_ACCOUNT_PAGES = 20;

export async function listRemoteComposioAccounts(
  env: ComposioClientEnv,
  userId: string,
): Promise<{ items: RemoteComposioAccount[]; complete: boolean }> {
  const results: RemoteComposioAccount[] = [];
  let cursor: string | null = null;
  let complete = false;
  for (let page = 0; page < MAX_REMOTE_ACCOUNT_PAGES; page += 1) {
    const query = `/api/v3/connected_accounts?user_ids=${encodeURIComponent(userId)}&limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
    const response = await composioFetch(env, query);
    if (!response.ok) {
      throw new Error(`composio_accounts_list_failed:${response.status}`);
    }
    const data = await response.json() as {
      items?: Array<Record<string, unknown>>;
      next_cursor?: string | null;
    };
    const items = data.items ?? [];
    for (const item of items) {
      const id = typeof item.id === "string" ? item.id : null;
      const toolkitObj = item.toolkit && typeof item.toolkit === "object" ? item.toolkit as Record<string, unknown> : null;
      const toolkitSlug = typeof toolkitObj?.slug === "string" ? toolkitObj.slug.toLowerCase() : null;
      if (!id || !toolkitSlug) continue;
      results.push({
        id,
        toolkitSlug,
        status: mapRemoteStatus(typeof item.status === "string" ? item.status : undefined),
        alias: typeof item.alias === "string" && item.alias.trim() ? item.alias.trim() : null,
        accountHint: extractAccountHint(item),
      });
    }
    cursor = typeof data.next_cursor === "string" && data.next_cursor.trim() ? data.next_cursor.trim() : null;
    if (!cursor) {
      complete = true;
      break;
    }
  }
  return { items: results, complete };
}

export async function updateRemoteComposioAlias(
  env: ComposioClientEnv,
  connectionId: string,
  alias: string,
): Promise<void> {
  // Best-effort: Composio supports updating connection alias so multi-account routing can address by label.
  await composioFetch(
    env,
    `/api/v3/connected_accounts/${encodeURIComponent(connectionId)}`,
    { method: "PATCH", body: { alias } },
  ).catch(() => {});
}

export async function deleteRemoteComposioAccount(
  env: ComposioClientEnv,
  connectionId: string,
): Promise<void> {
  // Always request upstream OAuth revocation on delete (`revoke_on_delete=true`).
  const response = await composioFetch(
    env,
    `/api/v3/connected_accounts/${encodeURIComponent(connectionId)}?revoke_on_delete=true`,
    { method: "DELETE" },
  );
  if (!response.ok && response.status !== 404) {
    throw new Error(`composio_account_delete_failed:${response.status}`);
  }
}

export async function fetchManagedOAuthCatalog(
  env: ComposioClientEnv,
): Promise<ComposioCatalogEntry[]> {
  const entries: ComposioCatalogEntry[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < 25; page++) {
    const query = `/api/v3/toolkits?sort_by=usage&limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
    const response = await composioFetch(env, query);
    if (!response.ok) break;
    const data = await response.json() as {
      items?: Array<{
        slug?: string;
        name?: string;
        composio_managed_auth_schemes?: string[];
        meta?: { description?: string; logo?: string; tools_count?: number };
      }>;
      next_cursor?: string | null;
    };
    const items = data.items ?? [];
    if (!items.length) break;
    for (const item of items) {
      const slug = item.slug?.trim().toLowerCase();
      if (!slug || COMPOSIO_EXCLUDED_TOOLKITS.has(slug)) continue;
      const managed = item.composio_managed_auth_schemes ?? [];
      if (!managed.some((scheme) => scheme.toUpperCase().startsWith("OAUTH"))) continue;
      entries.push({
        slug,
        name: item.name?.trim() || slug,
        description: (item.meta?.description ?? "").trim().slice(0, 180),
        logo: typeof item.meta?.logo === "string" ? item.meta.logo : null,
        toolsCount: typeof item.meta?.tools_count === "number" ? item.meta.tools_count : 0,
        rateTier: composioRateTierForSlug(slug),
      });
    }
    cursor = data.next_cursor ?? null;
    if (!cursor) break;
  }
  return entries;
}

export async function fetchComposioToolMeta(
  env: ComposioClientEnv,
  toolSlug: string,
): Promise<{ toolkitSlug: string; tags: string[]; tier: ComposioToolTier } | null> {
  const response = await composioFetch(
    env,
    `/api/v3/tools/${encodeURIComponent(toolSlug)}`,
  );
  if (!response.ok) return null;
  const data = await response.json() as {
    slug?: string;
    toolkit?: { slug?: string };
    tags?: string[];
  };
  const toolkitSlug = data.toolkit?.slug?.trim().toLowerCase()
    || toolSlug.split("_")[0]?.toLowerCase()
    || "";
  const tags = Array.isArray(data.tags) ? data.tags.filter((t): t is string => typeof t === "string") : [];
  return {
    toolkitSlug,
    tags,
    tier: classifyComposioToolTier(toolSlug, tags),
  };
}

/**
 * Forward one JSON-RPC MCP message to a Composio Tool Router MCP URL and
 * parse its Streamable HTTP (`text/event-stream` or `application/json`) response.
 */
export async function callComposioMcp(
  env: ComposioClientEnv,
  mcpUrl: string,
  rpcBody: Record<string, unknown>,
): Promise<{ status: number; payload: unknown }> {
  const response = await composioFetch(env, mcpUrl, {
    method: "POST",
    headers: {
      accept: "application/json, text/event-stream",
    },
    body: rpcBody,
    timeoutMs: 40_000,
  });
  const text = await response.text();
  if (!response.ok) {
    return { status: response.status, payload: text };
  }
  const contentType = response.headers.get("content-type") ?? "";
  if (contentType.includes("text/event-stream")) {
    const dataLines = text
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trim())
      .filter(Boolean);
    const last = dataLines[dataLines.length - 1];
    if (last) {
      try {
        return { status: 200, payload: JSON.parse(last) };
      } catch {
        return { status: 200, payload: last };
      }
    }
  }
  try {
    return { status: 200, payload: JSON.parse(text) };
  } catch {
    return { status: 200, payload: text };
  }
}
