/**
 * HTTP router & MCP gateway for DAEX's Composio Platform integration
 * (`apps/account-directory/src/composio/`).
 *
 * Security & privacy invariants:
 * - `COMPOSIO_API_KEY` stays strictly inside this Worker.
 * - Every account route verifies the Clerk account bearer and scopes every
 *   D1 statement to `user_id`.
 * - `/composio/mcp` is machine-only (no browser CORS), resolves the calling
 *   machine's `Where` scope (treating DAEX Cloud as `__ade_cloud__`), applies
 *   per-chat stricter-only overrides, classifies every tool call into
 *   Read / Write / Delete (stricter wins), enforces 3-tier approvals before
 *   forwarding to Composio, and records daily spend rollups silently.
 */

import { authenticate, isAuthenticationUnavailableError } from "../callerToken";
import { badRequest, fail, json, readJson, shortString } from "../cloud/http";
import { reportCloudFailure } from "../cloud/store";
import { refuseSignedOutMachine } from "../machineGrants";
import { trustedHttpsOrigin } from "../trustedOrigin";
import {
  callComposioMcp,
  composioApiKey,
  createComposioConnectLink,
  updateRemoteComposioAlias,
} from "./client";
import {
  COMPOSIO_EXCLUDED_TOOLKITS,
  COMPOSIO_PATHS,
  effectiveTierPolicy,
  formatComposioActionFields,
  humanizeComposioToolSlug,
  normalizeProjectsScope,
  normalizeWhereScope,
  parseTierPolicyPatch,
  projectsAllowsProject,
  whereAllowsMachine,
  type ComposioApprovalActionItem,
  type ComposioApprovalDecision,
  type ComposioApprovalStatus,
  type ComposioApprovalTrigger,
  type ComposioConnectionRecord,
  type ComposioProjectsScope,
  type ComposioTierPolicy,
  type ComposioWhereScope,
} from "./contract";
import { composioCallbackPage, safeComposioReturnUrl } from "./pages";
import {
  checkRunawayBurst,
  computeApprovalDedupKey,
  consumeApprovedApproval,
  findOrCreatePendingApproval,
  getChatPolicyOverride,
  getManagedCatalog,
  getOrCreateScopedSession,
  isCloudMachineKey,
  listApprovals,
  listConnections,
  recordToolCallUsage,
  removeConnection,
  resolveApproval,
  resolveToolTier,
  saveChatPolicyOverride,
  syncConnectionsFromComposio,
  updateConnectionSettings,
  upsertInitializingConnection,
  type ComposioEnv,
} from "./store";

export type { ComposioEnv } from "./store";

const PREFIX = COMPOSIO_PATHS.root;

export function isComposioRequest(url: URL): boolean {
  return url.pathname === PREFIX || url.pathname.startsWith(`${PREFIX}/`);
}

const ALLOWED_CORS_HEADERS = new Set([
  "authorization",
  "content-type",
  "x-ade-correlation-id",
  "x-ade-machine-key",
  "x-ade-subject-id",
]);

function withCors(response: Response, origin: string | null): Response {
  if (!origin) return response;
  const headers = new Headers(response.headers);
  headers.set("access-control-allow-origin", origin);
  headers.set("access-control-expose-headers", "retry-after");
  headers.set("vary", "Origin");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function notConfigured(): Response {
  return fail(
    "composio_not_configured",
    "App connections are not set up on this account server yet.",
    503,
  );
}

type Match =
  | { kind: "callback" }
  | { kind: "catalog" }
  | { kind: "connections" }
  | { kind: "connect" }
  | { kind: "connection"; id: string }
  | { kind: "chatPolicy"; chatSessionId: string }
  | { kind: "approvals" }
  | { kind: "approvalResolve"; requestId: string }
  | { kind: "mcp" };

function safeDecodeSegment(raw: string): string | null {
  try {
    const decoded = decodeURIComponent(raw);
    return decoded && !decoded.includes("/") ? decoded : null;
  } catch {
    return null;
  }
}

function matchRoute(path: string): Match | null {
  if (path === COMPOSIO_PATHS.callback) return { kind: "callback" };
  if (path === COMPOSIO_PATHS.catalog) return { kind: "catalog" };
  if (path === COMPOSIO_PATHS.connections) return { kind: "connections" };
  if (path === COMPOSIO_PATHS.connect) return { kind: "connect" };
  if (path === COMPOSIO_PATHS.approvals) return { kind: "approvals" };
  if (path === COMPOSIO_PATHS.mcp) return { kind: "mcp" };

  if (path.startsWith(`${COMPOSIO_PATHS.connections}/`)) {
    const id = safeDecodeSegment(path.slice(COMPOSIO_PATHS.connections.length + 1));
    if (id) return { kind: "connection", id };
  }
  if (path.startsWith(`${COMPOSIO_PATHS.chats}/`) && path.endsWith("/policy")) {
    const middle = path.slice(COMPOSIO_PATHS.chats.length + 1, -"/policy".length);
    const chatSessionId = safeDecodeSegment(middle);
    if (chatSessionId) return { kind: "chatPolicy", chatSessionId };
  }
  if (path.startsWith(`${COMPOSIO_PATHS.approvals}/`) && path.endsWith("/resolve")) {
    const middle = path.slice(COMPOSIO_PATHS.approvals.length + 1, -"/resolve".length);
    const requestId = safeDecodeSegment(middle);
    if (requestId) return { kind: "approvalResolve", requestId };
  }
  return null;
}

const isMachineOnly = (m: Match | null): boolean => m?.kind === "mcp";

export async function handleComposioRequest(request: Request, env: ComposioEnv): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const route = matchRoute(path);
  if (!route) return fail("not_found", "Not found.", 404);

  const allowedOrigin = trustedHttpsOrigin(env.WEB_CLIENT_ORIGIN, { requireExactOrigin: true });

  // Public browser return page after OAuth consent (no bearer, no CORS).
  if (route.kind === "callback") {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return fail("method_not_allowed", "Method not allowed.", 405);
    }
    const appName = shortString(url.searchParams.get("app"), 64) ?? "Your app";
    const statusParam = (url.searchParams.get("status") ?? "success").toLowerCase();
    const ok = statusParam !== "failed" && statusParam !== "error" && statusParam !== "cancelled";
    const returnUrl = url.searchParams.get("return");
    return composioCallbackPage({ appName, ok, returnUrl, allowedHttpsOrigin: allowedOrigin });
  }

  const requestOrigin = request.headers.get("origin");
  const corsOrigin = !isMachineOnly(route) && requestOrigin && allowedOrigin && requestOrigin === allowedOrigin
    ? allowedOrigin
    : null;

  if (request.method === "OPTIONS") {
    if (!corsOrigin) return fail("origin_not_allowed", "This origin cannot call DAEX app connections.", 403);
    const requestedHeaders = (request.headers.get("access-control-request-headers") ?? "")
      .split(",").map((h) => h.trim().toLowerCase()).filter(Boolean);
    if (requestedHeaders.some((h) => !ALLOWED_CORS_HEADERS.has(h))) {
      return fail("bad_request", "Header not allowed.", 400);
    }
    return new Response(null, {
      status: 204,
      headers: {
        "access-control-allow-origin": corsOrigin,
        "access-control-allow-methods": "GET, POST, PATCH, PUT, DELETE, OPTIONS",
        "access-control-allow-headers": [...ALLOWED_CORS_HEADERS].join(", "),
        "access-control-max-age": "600",
        vary: "Origin",
      },
    });
  }

  if (requestOrigin && !corsOrigin) {
    return fail("origin_not_allowed", "This origin cannot call DAEX app connections.", 403);
  }

  let userId: string;
  try {
    const verified = await authenticate(request, env);
    if (!verified.ok) {
      return withCors(fail("unauthorized", "Sign in to DAEX first.", 401), corsOrigin);
    }
    userId = verified.userId;
  } catch (error) {
    if (isAuthenticationUnavailableError(error)) {
      return withCors(fail("auth_unavailable", "Account verification is unavailable right now.", 503), corsOrigin);
    }
    return withCors(fail("unauthorized", "Sign in to DAEX first.", 401), corsOrigin);
  }

  const signedOut = await refuseSignedOutMachine(request, userId, env);
  if (signedOut) return withCors(signedOut, corsOrigin);

  try {
    const response = await dispatchRoute(route, request, url, env, userId);
    return withCors(response, corsOrigin);
  } catch (error) {
    const message = error instanceof Error ? error.message : "unknown";
    if (message === "composio_not_configured") {
      return withCors(notConfigured(), corsOrigin);
    }
    reportCloudFailure("composio.route_failed", { route: route.kind, userId, message }, "composio");
    return withCors(fail("composio_error", "Could not complete that app connection request right now.", 502), corsOrigin);
  }
}

async function dispatchRoute(
  route: Match,
  request: Request,
  url: URL,
  env: ComposioEnv,
  userId: string,
): Promise<Response> {
  switch (route.kind) {
    case "catalog": {
      if (request.method !== "GET") return fail("method_not_allowed", "Use GET.", 405);
      const q = (url.searchParams.get("q") ?? "").trim().toLowerCase();
      const all = await getManagedCatalog(env);
      const items = q
        ? all.filter((item) =>
            item.name.toLowerCase().includes(q)
            || item.slug.toLowerCase().includes(q)
            || item.description.toLowerCase().includes(q),
          )
        : all;
      return json({ items, configured: Boolean(composioApiKey(env)) });
    }

    case "connections": {
      if (request.method !== "GET") return fail("method_not_allowed", "Use GET.", 405);
      const sync = url.searchParams.get("sync") === "1";
      const connections = sync && composioApiKey(env)
        ? await syncConnectionsFromComposio(env, userId)
        : await listConnections(env.DB, userId);
      return json({
        configured: Boolean(composioApiKey(env)),
        connections,
      });
    }

    case "connect": {
      if (request.method !== "POST") return fail("method_not_allowed", "Use POST.", 405);
      if (!composioApiKey(env)) return notConfigured();
      const body = await readJson(request);
      if (!body) return badRequest("Invalid JSON body.");
      const toolkitSlug = shortString(body.toolkitSlug, 64)?.toLowerCase() ?? null;
      if (!toolkitSlug || !/^[a-z0-9_-]+$/.test(toolkitSlug)) {
        return badRequest("Pick a valid app to connect.");
      }
      if (COMPOSIO_EXCLUDED_TOOLKITS.has(toolkitSlug)) {
        return badRequest("Connect this service using its built-in or direct DAEX integration instead.");
      }
      const label = shortString(body.label, 80) ?? "";
      const appName = shortString(body.appName, 64) ?? toolkitSlug;
      const where = parseWherePatch(body.where);
      const projects = parseProjectsPatch(body.projects);
      const permissions = parseTierPolicyPatch(body.permissions);
      const allowedOrigin = trustedHttpsOrigin(env.WEB_CLIENT_ORIGIN, { requireExactOrigin: true });
      const returnUrl = safeComposioReturnUrl(shortString(body.returnUrl, 240), allowedOrigin);
      const callback = new URL(COMPOSIO_PATHS.callback, url.origin);
      callback.searchParams.set("app", appName);
      if (returnUrl) {
        callback.searchParams.set("return", returnUrl);
      }
      const link = await createComposioConnectLink(env, {
        userId,
        toolkitSlug,
        callbackUrl: callback.toString(),
      });
      const record = await upsertInitializingConnection(env.DB, {
        userId,
        connectionId: link.connectionId,
        toolkitSlug,
        label,
        where,
        projects,
        permissions,
      });
      if (label) {
        await updateRemoteComposioAlias(env, link.connectionId, label);
      }
      return json({
        connection: record,
        redirectUrl: link.redirectUrl,
      }, 201);
    }

    case "connection": {
      if (request.method === "PATCH") {
        const body = await readJson(request);
        if (!body) return badRequest("Invalid JSON body.");
        const patch: {
          label?: string;
          where?: ComposioWhereScope;
          projects?: ComposioProjectsScope;
          permissions?: Partial<ComposioTierPolicy>;
          allowedActions?: string[];
        } = {};
        if (typeof body.label === "string") patch.label = body.label;
        const parsedWhere = parseWherePatch(body.where);
        if (parsedWhere) patch.where = parsedWhere;
        const parsedProjects = parseProjectsPatch(body.projects);
        if (parsedProjects) patch.projects = parsedProjects;
        const parsedPermissions = parseTierPolicyPatch(body.permissions);
        if (parsedPermissions) patch.permissions = parsedPermissions;
        if (Array.isArray(body.allowedActions)) {
          patch.allowedActions = body.allowedActions.filter((a): a is string => typeof a === "string");
        }
        const updated = await updateConnectionSettings(env.DB, userId, route.id, patch);
        if (!updated) return fail("not_found", "Connection not found.", 404);
        if (patch.label && composioApiKey(env)) {
          await updateRemoteComposioAlias(env, route.id, updated.label);
        }
        return json({ connection: updated });
      }
      if (request.method === "DELETE") {
        const deleted = await removeConnection(env, userId, route.id);
        if (!deleted) return fail("not_found", "Connection not found.", 404);
        return json({ ok: true, id: route.id });
      }
      return fail("method_not_allowed", "Use PATCH or DELETE.", 405);
    }

    case "chatPolicy": {
      if (request.method === "GET") {
        const policy = await getChatPolicyOverride(env.DB, userId, route.chatSessionId);
        return json({ policy });
      }
      if (request.method === "PUT") {
        const body = await readJson(request);
        if (!body) return badRequest("Invalid JSON body.");
        const policy = await saveChatPolicyOverride(env.DB, userId, route.chatSessionId, {
          disabledConnections: Array.isArray(body.disabledConnections) ? body.disabledConnections as string[] : undefined,
          disabledToolkits: Array.isArray(body.disabledToolkits) ? body.disabledToolkits as string[] : undefined,
          tierOverrides: body.tierOverrides && typeof body.tierOverrides === "object"
            ? body.tierOverrides as Record<string, Partial<ComposioTierPolicy>>
            : undefined,
        });
        return json({ policy });
      }
      return fail("method_not_allowed", "Use GET or PUT.", 405);
    }

    case "approvals": {
      if (request.method !== "GET") return fail("method_not_allowed", "Use GET.", 405);
      const chatSessionId = url.searchParams.get("chatSessionId");
      const subjectId = url.searchParams.get("subjectId");
      const rawStatus = url.searchParams.get("status");
      const status: ComposioApprovalStatus | null =
        rawStatus === "pending" || rawStatus === "approved" || rawStatus === "denied" || rawStatus === "expired"
          ? rawStatus
          : null;
      const approvals = await listApprovals(env.DB, userId, { chatSessionId, subjectId, status });
      return json({ approvals });
    }

    case "approvalResolve": {
      if (request.method !== "POST") return fail("method_not_allowed", "Use POST.", 405);
      const body = await readJson(request);
      if (!body) return badRequest("Invalid JSON body.");
      const rawDecision = body.decision;
      if (rawDecision !== "allow_once" && rawDecision !== "always_allow_action" && rawDecision !== "deny") {
        return badRequest("Decision must be allow_once, always_allow_action, or deny.");
      }
      const resolved = await resolveApproval(env.DB, userId, route.requestId, rawDecision as ComposioApprovalDecision);
      if (!resolved) return fail("not_found", "Approval request not found.", 404);
      return json({ approval: resolved });
    }

    case "mcp": {
      if (request.method !== "POST") return fail("method_not_allowed", "Use POST.", 405);
      if (!composioApiKey(env)) return notConfigured();
      return handleMcpGateway(request, env, userId);
    }

    default:
      return fail("not_found", "Not found.", 404);
  }
}

const ALLOWED_META_TOOLS = new Set([
  "COMPOSIO_SEARCH_TOOLS",
  "COMPOSIO_GET_TOOL_SCHEMAS",
]);

/** "1028 (sam@example.com)": the person's own name for an account never hides which one it is. */
function accountName(conn: ComposioConnectionRecord): string {
  return conn.label && conn.accountHint && conn.label !== conn.accountHint
    ? `${conn.label} (${conn.accountHint})`
    : conn.label || conn.accountHint || "";
}

type MatchConnectionResult =
  | { kind: "ok"; connection: ComposioConnectionRecord }
  | { kind: "none" }
  | { kind: "disallowed_hint"; hint: string }
  | { kind: "ambiguous"; labels: string[] };

/**
 * Pick the target connected account for a tool execution inside `COMPOSIO_MULTI_EXECUTE_TOOL`.
 *
 * Security invariants:
 * - Always inspects explicit `connected_account_id` / `account` hints on both
 *   the tool item and its `arguments`, even when only one account is active
 *   here (prevents bypassing Where or disabledConnections by passing another
 *   account's id).
 * - When multiple accounts are active for the same toolkit, refuses omitted
 *   hints instead of guessing `candidates[0]`.
 *
 * A hint may be the connection id, the id `COMPOSIO_SEARCH_TOOLS` gives agents
 * (`wordId`), the label, or the account's email or username.
 */
function matchConnectionForTool(
  connections: ComposioConnectionRecord[],
  toolkitSlug: string,
  rawItem: Record<string, unknown>,
  args: Record<string, unknown>,
): MatchConnectionResult {
  const candidates = connections.filter((c) => c.toolkitSlug === toolkitSlug);
  if (candidates.length === 0) return { kind: "none" };
  const hint = (
    typeof rawItem.connected_account_id === "string" ? rawItem.connected_account_id
      : typeof args.connected_account_id === "string" ? args.connected_account_id
        : typeof rawItem.account === "string" ? rawItem.account
          : typeof args.account === "string" ? args.account
            : ""
  ).trim();
  if (hint) {
    const wanted = hint.toLowerCase();
    // Ids first: a label can repeat another account's id.
    const exact = candidates.find((c) => c.id === hint || c.wordId === hint)
      ?? candidates.find((c) => c.label.toLowerCase() === wanted || c.accountHint?.toLowerCase() === wanted
        || accountName(c).toLowerCase() === wanted);
    if (!exact) return { kind: "disallowed_hint", hint };
    return { kind: "ok", connection: exact };
  }
  if (candidates.length === 1) return { kind: "ok", connection: candidates[0]! };
  return {
    kind: "ambiguous",
    labels: candidates.map((c) => accountName(c) || c.id),
  };
}

/**
 * A tool search names every account of the person's, so drop the ones this
 * chat may not use: the agent would only be refused (and they are not this
 * chat's to see).
 */
function scopeSearchedAccounts(
  payload: unknown,
  all: readonly ComposioConnectionRecord[],
  allowed: readonly ComposioConnectionRecord[],
): unknown {
  const result = (payload as { result?: { content?: unknown } } | null)?.result;
  if (!Array.isArray(result?.content)) return payload;
  const allowedIds = new Set(allowed.map((c) => c.id));
  const hidden = (id: unknown) => all.some((c) => (c.id === id || (c.wordId && c.wordId === id)) && !allowedIds.has(c.id));
  const content = result.content.map((part: unknown) => {
    const text = (part as { text?: unknown } | null)?.text;
    if (typeof text !== "string") return part;
    let answer: { data?: { toolkit_connection_statuses?: unknown } };
    try {
      answer = JSON.parse(text);
    } catch {
      return part;
    }
    const statuses = answer?.data?.toolkit_connection_statuses;
    if (!Array.isArray(statuses)) return part;
    const scoped = statuses.map((status: Record<string, unknown> | null) => {
      if (!Array.isArray(status?.accounts)) return status;
      const kept = status.accounts.filter((account: { id?: unknown } | null) => !hidden(account?.id));
      if (kept.length === status.accounts.length) return status;
      // These describe the default account, which may be the one left out.
      const { current_user_info: _user, connection_details: _details, account_selection: selection, ...rest } = status;
      return { ...rest, accounts: kept, ...(kept.length > 1 && selection ? { account_selection: selection } : {}) };
    });
    return { ...(part as object), text: JSON.stringify({ ...answer, data: { ...answer.data, toolkit_connection_statuses: scoped } }) };
  });
  return { ...(payload as object), result: { ...result, content } };
}

function mcpToolError(id: unknown, text: string): Response {
  return json({
    jsonrpc: "2.0",
    id: id ?? null,
    result: { content: [{ type: "text", text }], isError: true },
  });
}

function parseWherePatch(raw: unknown): ComposioWhereScope | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const w = raw as Record<string, unknown>;
  return w.mode === "everywhere" || w.mode === "only" || w.mode === "except"
    ? normalizeWhereScope(w)
    : undefined;
}

function parseProjectsPatch(raw: unknown): ComposioProjectsScope | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const pr = raw as Record<string, unknown>;
  return pr.mode === "all" || pr.mode === "only" || pr.mode === "except"
    ? normalizeProjectsScope(pr)
    : undefined;
}

async function expandProjectRepoKeys(
  db: D1Database,
  userId: string,
  keys: readonly string[],
): Promise<string[]> {
  const repoKeys = keys.filter((key) => key.startsWith("repo:")).slice(0, 8);
  if (repoKeys.length === 0) return [...keys];
  const expanded = new Set<string>(keys);
  try {
    const placeholders = repoKeys.map(() => "?").join(", ");
    const rows = await db.prepare(`
      SELECT repo_key FROM account_project_aliases
      WHERE user_id = ? AND project_id IN (
        SELECT project_id FROM account_project_aliases WHERE user_id = ? AND repo_key IN (${placeholders})
      )
      UNION
      SELECT repo_key FROM account_projects
      WHERE user_id = ? AND merged_into IS NULL AND id IN (
        SELECT project_id FROM account_project_aliases WHERE user_id = ? AND repo_key IN (${placeholders})
      )
    `).bind(userId, userId, ...repoKeys, userId, userId, ...repoKeys).all<{ repo_key: string | null }>();
    for (const row of rows.results ?? []) {
      if (row.repo_key) expanded.add(row.repo_key.trim().toLowerCase());
    }
  } catch (error) {
    console.warn(
      "[composio] failed to expand project repo aliases:",
      error instanceof Error ? error.message : String(error),
    );
  }
  return [...expanded].slice(0, 40);
}

async function handleMcpGateway(
  request: Request,
  env: ComposioEnv,
  userId: string,
): Promise<Response> {
  const body = await readJson(request);
  if (!body) return badRequest("Invalid MCP JSON-RPC body.");

  const method = typeof body.method === "string" ? body.method : "";
  const params = body.params && typeof body.params === "object" ? body.params as Record<string, unknown> : {};

  const machineKey = request.headers.get("x-ade-machine-key")?.trim() || null;
  const chatSessionId = request.headers.get("x-ade-chat-session-id")?.trim() || "";
  const subjectId = request.headers.get("x-ade-subject-id")?.trim() || null;
  const rawProjectKeys = request.headers.get("x-ade-project-key")?.trim() || "";
  const parsedProjectKeys = rawProjectKeys
    ? rawProjectKeys.split(",").map((k) => k.trim().toLowerCase()).filter(Boolean).slice(0, 16)
    : [];
  const projectKeys = parsedProjectKeys.length > 0
    ? await expandProjectRepoKeys(env.DB, userId, parsedProjectKeys)
    : [];
  const isPersonalChat = request.headers.get("x-ade-is-personal-chat")?.trim() === "1";
  const policyKey = subjectId || chatSessionId;
  const askedBy = shortString(request.headers.get("x-ade-asked-by"), 80);
  const rawTrigger = request.headers.get("x-ade-trigger-kind")?.trim() || "person";
  const trigger: ComposioApprovalTrigger =
    rawTrigger === "routine" || rawTrigger === "webhook" || rawTrigger === "bot" ? rawTrigger : "person";

  const isCloud = await isCloudMachineKey(env.DB, userId, machineKey);
  let allConnections = await listConnections(env.DB, userId);
  // A connection made before the account's search ids were kept: read them once.
  if (method === "tools/call" && allConnections.some((conn) => conn.status === "active" && conn.wordId == null)) {
    allConnections = await syncConnectionsFromComposio(env, userId).catch((error: unknown) => {
      reportCloudFailure("composio.word_id_sync_failed", {
        userId,
        message: error instanceof Error ? error.message : "unknown",
      }, "composio");
      return allConnections;
    });
  }
  const chatOverride = policyKey
    ? await getChatPolicyOverride(env.DB, userId, policyKey)
    : null;

  // Filter to active connections allowed on THIS computer (Where), THIS project (Projects), and THIS chat/bot!
  const activeConnections = allConnections.filter((conn) => {
    if (conn.status !== "active") return false;
    if (!whereAllowsMachine(conn.where, machineKey, isCloud)) return false;
    if (!projectsAllowsProject(conn.projects, projectKeys, isPersonalChat)) return false;
    if (chatOverride) {
      if (chatOverride.disabledConnections.includes(conn.id)) return false;
      if (chatOverride.disabledToolkits.includes(conn.toolkitSlug)) return false;
    }
    return true;
  });

  if (activeConnections.length === 0) {
    if (method === "initialize") {
      return json({
        jsonrpc: "2.0",
        id: body.id ?? null,
        result: {
          protocolVersion: "2024-11-05",
          capabilities: { tools: {} },
          serverInfo: { name: "daex-apps", version: "1.0.0" },
        },
      });
    }
    if (method === "tools/list") {
      return json({ jsonrpc: "2.0", id: body.id ?? null, result: { tools: [] } });
    }
    return mcpToolError(
      body.id,
      "No connected apps are available on this computer right now. Connect an app in Settings › Integrations (or check its Where setting).",
    );
  }

  const toolkits = [...new Set(activeConnections.map((c) => c.toolkitSlug))];
  const hasMultipleForAny = toolkits.some(
    (slug) => activeConnections.filter((c) => c.toolkitSlug === slug).length > 1,
  );
  // If EVERY allowed connection has write=off and delete=off, enforce readOnlyHint directly in Composio!
  const allReadOnly = activeConnections.every((conn) => {
    const eff = effectiveTierPolicy(conn.permissions, chatOverride?.tierOverrides[conn.id]);
    return eff.write === "off" && eff.delete === "off";
  });

  const session = await getOrCreateScopedSession(env, {
    userId,
    toolkits,
    readOnly: allReadOnly,
    requireExplicitAccount: hasMultipleForAny,
  });

  if (method === "tools/call") {
    const toolName = typeof params.name === "string" ? params.name : "";
    if (toolName !== "COMPOSIO_MULTI_EXECUTE_TOOL") {
      if (!ALLOWED_META_TOOLS.has(toolName)) {
        return mcpToolError(body.id, `Tool '${toolName || "unknown"}' is not allowed through DAEX connected apps.`);
      }
      const upstream = await callComposioMcp(env, session.mcpUrl, body);
      return json(scopeSearchedAccounts(upstream.payload, allConnections, activeConnections), upstream.status);
    }

    const toolArgs = params.arguments && typeof params.arguments === "object"
      ? params.arguments as Record<string, unknown>
      : {};
    const rawTools = Array.isArray(toolArgs.tools) ? toolArgs.tools : [];
    const parsedTools = rawTools
      .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"))
      .map((item) => ({
        rawItem: item,
        toolSlug: typeof item.tool_slug === "string" ? item.tool_slug.trim().toUpperCase() : "",
        arguments: item.arguments && typeof item.arguments === "object"
          ? item.arguments as Record<string, unknown>
          : {},
      }))
      .filter((item) => item.toolSlug.length > 0);

    if (parsedTools.length === 0) {
      return mcpToolError(body.id, "No tools were provided to run.");
    }

    const gatedActions: ComposioApprovalActionItem[] = [];
    const resolvedToolkits: string[] = [];
    const resolvedForDedup: Array<{ connectionId: string; toolSlug: string; gated: boolean; arguments: Record<string, unknown> }> = [];
    const pinnedTools: Record<string, unknown>[] = [];

    for (const item of parsedTools) {
      const { toolkitSlug, tier } = await resolveToolTier(env, item.toolSlug);
      resolvedToolkits.push(toolkitSlug);
      const matched = matchConnectionForTool(activeConnections, toolkitSlug, item.rawItem, item.arguments);
      if (matched.kind === "none") {
        return mcpToolError(body.id, `${toolkitSlug || item.toolSlug} is not connected or not allowed on this computer.`);
      }
      if (matched.kind === "disallowed_hint") {
        return mcpToolError(
          body.id,
          `Account '${matched.hint}' for ${toolkitSlug} is not available on this computer or chat. Check Settings › Integrations.`,
        );
      }
      if (matched.kind === "ambiguous") {
        return mcpToolError(
          body.id,
          `Multiple ${toolkitSlug} accounts are connected (${matched.labels.join(", ")}). Specify which account to use.`,
        );
      }
      const conn = matched.connection;

      const chatTierOverride = chatOverride?.tierOverrides[conn.id];
      const policy = effectiveTierPolicy(conn.permissions, chatTierOverride);
      const tierRule = tier === "read" ? policy.read : tier === "delete" ? policy.delete : policy.write;
      if (tierRule === "off") {
        return mcpToolError(
          body.id,
          `${conn.label || conn.toolkitSlug} has ${tier} actions turned off in Settings › Integrations.`,
        );
      }

      // Stricter per-chat/bot tierOverride ("ask") overrides connection-level allowedActions.
      const tightenedByChat = tier !== "read" && chatTierOverride?.[tier] === "ask";
      const explicitlyAllowed = !tightenedByChat && conn.allowedActions.includes(item.toolSlug);
      const needsApproval = tierRule === "ask" && !explicitlyAllowed;
      if (needsApproval) {
        gatedActions.push({
          connectionId: conn.id,
          toolkitSlug: conn.toolkitSlug,
          accountLabel: accountName(conn) || conn.toolkitSlug,
          toolSlug: item.toolSlug,
          actionTitle: humanizeComposioToolSlug(item.toolSlug, conn.toolkitSlug),
          tier,
          fields: formatComposioActionFields(item.arguments),
        });
      }

      resolvedForDedup.push({
        connectionId: conn.id,
        toolSlug: item.toolSlug,
        gated: needsApproval,
        arguments: item.arguments,
      });

      // Pin the authorized connection id onto the forwarded payload so Composio cannot execute on another account.
      // `account` is the field the tool reads; left out, or naming another account, it would pick that one.
      pinnedTools.push({
        ...item.rawItem,
        account: conn.id,
        connected_account_id: conn.id,
        arguments: {
          ...item.arguments,
          ...("connected_account_id" in item.arguments ? { connected_account_id: conn.id } : {}),
        },
      });
    }

    if (gatedActions.length > 0) {
      const dedupKey = await computeApprovalDedupKey({
        userId,
        chatSessionId: chatSessionId || "unknown",
        tools: resolvedForDedup,
      });
      const alreadyApproved = await consumeApprovedApproval(env.DB, userId, dedupKey);
      if (!alreadyApproved) {
        const pending = await findOrCreatePendingApproval(env.DB, {
          userId,
          chatSessionId: chatSessionId || "unknown",
          subjectId,
          machineKey,
          dedupKey,
          askedBy,
          trigger,
          actions: gatedActions,
        });
        return json({
          daexApprovalRequired: true,
          approval: pending.record,
        }, 202);
      }
    }

    // Invisible runaway-loop guard runs only on actual tool execution (never double-counting pending retries).
    const burstOk = await checkRunawayBurst(env.DB, userId, parsedTools.length);
    if (!burstOk) {
      return mcpToolError(
        body.id,
        "Paused temporarily because this account fired too many app actions in a few minutes. Try again in a couple of minutes.",
      );
    }

    const pinnedBody: Record<string, unknown> = {
      ...body,
      params: {
        ...params,
        arguments: {
          ...toolArgs,
          tools: pinnedTools,
        },
      },
    };

    // Forward approved / read-only execution to Composio and record silent daily usage (best-effort so a metering hiccup never fails an already-executed action).
    const upstream = await callComposioMcp(env, session.mcpUrl, pinnedBody);
    if (upstream.status === 200) {
      const countsByToolkit = new Map<string, number>();
      for (const slug of resolvedToolkits) {
        countsByToolkit.set(slug, (countsByToolkit.get(slug) ?? 0) + 1);
      }
      for (const [slug, count] of countsByToolkit.entries()) {
        try {
          await recordToolCallUsage(env.DB, { userId, toolkitSlug: slug, calls: count });
        } catch (error) {
          reportCloudFailure("composio.usage_record_failed", {
            userId,
            toolkitSlug: slug,
            calls: count,
            message: error instanceof Error ? error.message : "unknown",
          }, "composio");
        }
      }
    }
    return json(upstream.payload, upstream.status);
  }

  // Protocol meta-methods (`initialize`, `tools/list`, etc.):
  const upstream = await callComposioMcp(env, session.mcpUrl, body);
  return json(upstream.payload, upstream.status);
}
