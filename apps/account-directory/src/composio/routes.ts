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
  whereAllowsMachine,
  type ComposioApprovalActionItem,
  type ComposioApprovalDecision,
  type ComposioApprovalStatus,
  type ComposioApprovalTrigger,
  type ComposioConnectionRecord,
  type ComposioTierPolicy,
  type ComposioWhereScope,
} from "./contract";
import { composioCallbackPage } from "./pages";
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

function matchRoute(path: string): Match | null {
  if (path === COMPOSIO_PATHS.callback) return { kind: "callback" };
  if (path === COMPOSIO_PATHS.catalog) return { kind: "catalog" };
  if (path === COMPOSIO_PATHS.connections) return { kind: "connections" };
  if (path === COMPOSIO_PATHS.connect) return { kind: "connect" };
  if (path === COMPOSIO_PATHS.approvals) return { kind: "approvals" };
  if (path === COMPOSIO_PATHS.mcp) return { kind: "mcp" };

  if (path.startsWith(`${COMPOSIO_PATHS.connections}/`)) {
    const id = decodeURIComponent(path.slice(COMPOSIO_PATHS.connections.length + 1));
    if (id && !id.includes("/")) return { kind: "connection", id };
  }
  if (path.startsWith(`${COMPOSIO_PATHS.chats}/`) && path.endsWith("/policy")) {
    const middle = path.slice(COMPOSIO_PATHS.chats.length + 1, -"/policy".length);
    const chatSessionId = decodeURIComponent(middle);
    if (chatSessionId && !chatSessionId.includes("/")) return { kind: "chatPolicy", chatSessionId };
  }
  if (path.startsWith(`${COMPOSIO_PATHS.approvals}/`) && path.endsWith("/resolve")) {
    const middle = path.slice(COMPOSIO_PATHS.approvals.length + 1, -"/resolve".length);
    const requestId = decodeURIComponent(middle);
    if (requestId && !requestId.includes("/")) return { kind: "approvalResolve", requestId };
  }
  return null;
}

const isMachineOnly = (m: Match | null): boolean => m?.kind === "mcp";

export async function handleComposioRequest(request: Request, env: ComposioEnv): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const route = matchRoute(path);
  if (!route) return fail("not_found", "Not found.", 404);

  // Public browser return page after OAuth consent (no bearer, no CORS).
  if (route.kind === "callback") {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return fail("method_not_allowed", "Method not allowed.", 405);
    }
    const appName = shortString(url.searchParams.get("app"), 64) ?? "Your app";
    const statusParam = (url.searchParams.get("status") ?? "success").toLowerCase();
    const ok = statusParam !== "failed" && statusParam !== "error" && statusParam !== "cancelled";
    const returnUrl = url.searchParams.get("return");
    return composioCallbackPage({ appName, ok, returnUrl });
  }

  const requestOrigin = request.headers.get("origin");
  const allowedOrigin = trustedHttpsOrigin(env.WEB_CLIENT_ORIGIN, { requireExactOrigin: true });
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
      const returnUrl = shortString(body.returnUrl, 240);
      const callback = new URL(COMPOSIO_PATHS.callback, url.origin);
      callback.searchParams.set("app", appName);
      if (returnUrl && (returnUrl.startsWith("daex://") || returnUrl.startsWith("ade://") || (env.WEB_CLIENT_ORIGIN && returnUrl.startsWith(env.WEB_CLIENT_ORIGIN)))) {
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
          permissions?: Partial<ComposioTierPolicy>;
          allowedActions?: string[];
        } = {};
        if (typeof body.label === "string") patch.label = body.label;
        if (body.where && typeof body.where === "object") {
          const w = body.where as Record<string, unknown>;
          if (w.mode === "everywhere" || w.mode === "only" || w.mode === "except") {
            patch.where = {
              mode: w.mode,
              machines: Array.isArray(w.machines) ? w.machines.filter((m): m is string => typeof m === "string") : [],
            };
          }
        }
        if (body.permissions && typeof body.permissions === "object") {
          const p = body.permissions as Record<string, unknown>;
          patch.permissions = {
            ...(p.read === "auto" || p.read === "off" ? { read: p.read } : {}),
            ...(p.write === "ask" || p.write === "auto" || p.write === "off" ? { write: p.write } : {}),
            ...(p.delete === "ask" || p.delete === "auto" || p.delete === "off" ? { delete: p.delete } : {}),
          };
        }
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

/**
 * Pick the target connected account for a tool execution inside `COMPOSIO_MULTI_EXECUTE_TOOL`.
 * Respects explicit `account` / `connected_account_id` hints when multi-account is active.
 */
function matchConnectionForTool(
  connections: ComposioConnectionRecord[],
  toolkitSlug: string,
  args: Record<string, unknown>,
): ComposioConnectionRecord | null {
  const candidates = connections.filter((c) => c.toolkitSlug === toolkitSlug);
  if (candidates.length === 0) return null;
  if (candidates.length === 1) return candidates[0]!;
  const hint = typeof args.connected_account_id === "string"
    ? args.connected_account_id.trim()
    : typeof args.account === "string"
      ? args.account.trim()
      : "";
  if (hint) {
    const exact = candidates.find((c) =>
      c.id === hint
      || c.label.toLowerCase() === hint.toLowerCase()
      || (c.accountHint && c.accountHint.toLowerCase() === hint.toLowerCase()),
    );
    if (exact) return exact;
  }
  return candidates[0]!;
}

async function handleMcpGateway(
  request: Request,
  env: ComposioEnv,
  userId: string,
): Promise<Response> {
  const body = await readJson(request);
  if (!body) return badRequest("Invalid MCP JSON-RPC body.");

  const machineKey = request.headers.get("x-ade-machine-key")?.trim() || null;
  const chatSessionId = request.headers.get("x-ade-chat-session-id")?.trim() || "";
  const subjectId = request.headers.get("x-ade-subject-id")?.trim() || null;
  const policyKey = subjectId || chatSessionId;
  const askedBy = shortString(request.headers.get("x-ade-asked-by"), 80);
  const rawTrigger = request.headers.get("x-ade-trigger-kind")?.trim() || "person";
  const trigger: ComposioApprovalTrigger =
    rawTrigger === "routine" || rawTrigger === "webhook" || rawTrigger === "bot" ? rawTrigger : "person";

  const isCloud = await isCloudMachineKey(env.DB, userId, machineKey);
  const allConnections = await listConnections(env.DB, userId);
  const chatOverride = policyKey
    ? await getChatPolicyOverride(env.DB, userId, policyKey)
    : null;

  // Filter to active connections allowed on THIS machine (Where) and THIS chat/bot!
  const activeConnections = allConnections.filter((conn) => {
    if (conn.status !== "active") return false;
    if (!whereAllowsMachine(conn.where, machineKey, isCloud)) return false;
    if (chatOverride) {
      if (chatOverride.disabledConnections.includes(conn.id)) return false;
      if (chatOverride.disabledToolkits.includes(conn.toolkitSlug)) return false;
    }
    return true;
  });

  if (activeConnections.length === 0) {
    return json({
      jsonrpc: "2.0",
      id: body.id ?? null,
      result: {
        content: [{
          type: "text",
          text: "No connected apps are available on this computer right now. Connect an app in Settings › Integrations (or check its Where setting).",
        }],
        isError: true,
      },
    });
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

  const method = typeof body.method === "string" ? body.method : "";
  const params = body.params && typeof body.params === "object" ? body.params as Record<string, unknown> : {};

  // Gate `COMPOSIO_MULTI_EXECUTE_TOOL` BEFORE forwarding to Composio!
  if (method === "tools/call" && params.name === "COMPOSIO_MULTI_EXECUTE_TOOL") {
    const toolArgs = params.arguments && typeof params.arguments === "object"
      ? params.arguments as Record<string, unknown>
      : {};
    const rawTools = Array.isArray(toolArgs.tools) ? toolArgs.tools : [];
    const parsedTools = rawTools
      .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"))
      .map((item) => ({
        toolSlug: typeof item.tool_slug === "string" ? item.tool_slug.trim().toUpperCase() : "",
        arguments: item.arguments && typeof item.arguments === "object"
          ? item.arguments as Record<string, unknown>
          : {},
      }))
      .filter((item) => item.toolSlug.length > 0);

    if (parsedTools.length === 0) {
      return json({
        jsonrpc: "2.0",
        id: body.id ?? null,
        result: { content: [{ type: "text", text: "No tools were provided to run." }], isError: true },
      });
    }

    // Invisible runaway-loop guard (does not cap normal usage).
    const burstOk = await checkRunawayBurst(env.DB, userId, parsedTools.length);
    if (!burstOk) {
      return json({
        jsonrpc: "2.0",
        id: body.id ?? null,
        result: {
          content: [{
            type: "text",
            text: "Paused temporarily because this account fired too many app actions in a few minutes. Try again in a couple of minutes.",
          }],
          isError: true,
        },
      });
    }

    const gatedActions: ComposioApprovalActionItem[] = [];
    const resolvedToolkits: string[] = [];

    for (const item of parsedTools) {
      const { toolkitSlug, tier } = await resolveToolTier(env, item.toolSlug);
      resolvedToolkits.push(toolkitSlug);
      const conn = matchConnectionForTool(activeConnections, toolkitSlug, item.arguments);
      if (!conn) {
        return json({
          jsonrpc: "2.0",
          id: body.id ?? null,
          result: {
            content: [{
              type: "text",
              text: `${toolkitSlug || item.toolSlug} is not connected or not allowed on this computer.`,
            }],
            isError: true,
          },
        });
      }

      const policy = effectiveTierPolicy(conn.permissions, chatOverride?.tierOverrides[conn.id]);
      const tierRule = tier === "read" ? policy.read : tier === "delete" ? policy.delete : policy.write;
      if (tierRule === "off") {
        return json({
          jsonrpc: "2.0",
          id: body.id ?? null,
          result: {
            content: [{
              type: "text",
              text: `${conn.label || conn.toolkitSlug} has ${tier} actions turned off in Settings › Integrations.`,
            }],
            isError: true,
          },
        });
      }

      const explicitlyAllowed = conn.allowedActions.includes(item.toolSlug);
      if (tierRule === "ask" && !explicitlyAllowed) {
        gatedActions.push({
          connectionId: conn.id,
          toolkitSlug: conn.toolkitSlug,
          accountLabel: conn.label || conn.accountHint || conn.toolkitSlug,
          toolSlug: item.toolSlug,
          actionTitle: humanizeComposioToolSlug(item.toolSlug, conn.toolkitSlug),
          tier,
          fields: formatComposioActionFields(item.arguments),
        });
      }
    }

    if (gatedActions.length > 0) {
      const dedupKey = await computeApprovalDedupKey({
        userId,
        chatSessionId: chatSessionId || "unknown",
        tools: parsedTools,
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
          approval: pending,
        }, 202);
      }
    }

    // Forward approved / read-only execution to Composio and record silent daily usage!
    const upstream = await callComposioMcp(env, session.mcpUrl, body);
    if (upstream.status === 200) {
      const countsByToolkit = new Map<string, number>();
      for (const slug of resolvedToolkits) {
        countsByToolkit.set(slug, (countsByToolkit.get(slug) ?? 0) + 1);
      }
      for (const [slug, count] of countsByToolkit.entries()) {
        await recordToolCallUsage(env.DB, { userId, toolkitSlug: slug, calls: count });
      }
    }
    return json(upstream.payload, upstream.status);
  }

  // Free meta-tools (`initialize`, `tools/list`, `COMPOSIO_SEARCH_TOOLS`, `COMPOSIO_GET_TOOL_SCHEMAS`):
  const upstream = await callComposioMcp(env, session.mcpUrl, body);
  return json(upstream.payload, upstream.status);
}
