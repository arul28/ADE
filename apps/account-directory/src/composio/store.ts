/**
 * D1 store and orchestration helpers for Composio Platform connections,
 * per-machine Where scoping, 3-tier Read/Write/Delete policies, per-chat/bot
 * stricter-only overrides, durable approvals, cached sessions, daily spend
 * rollups, and silent Hobby-cap Sentry alerts.
 */

import { reportCloudFailure } from "../cloud/store";
import { sha256Hex } from "../sinkUtils";
import {
  composioApiKey,
  MAX_SEARCH_QUERIES,
  createComposioSession,
  deleteRemoteComposioAccount,
  fetchComposioAccountHints,
  fetchComposioToolMeta,
  fetchManagedOAuthCatalog,
  listRemoteComposioAccounts,
  type ComposioAccountStatus,
  type ComposioClientEnv,
} from "./client";
import {
  COMPOSIO_BACKGROUND_APPROVAL_TTL_MS,
  COMPOSIO_BURST_MAX_CALLS,
  COMPOSIO_BURST_WINDOW_MS,
  COMPOSIO_CAP_ALERT_THRESHOLDS,
  COMPOSIO_HOBBY_MONTHLY_MANAGED_CAP,
  COMPOSIO_MANAGED_CONNECTION_MICROS,
  COMPOSIO_RATE_MICROS,
  DEFAULT_COMPOSIO_TIER_POLICY,
  DEFAULT_PROJECTS_SCOPE,
  DEFAULT_WHERE_SCOPE,
  classifyComposioToolTier,
  composioRateTierForSlug,
  normalizeProjectsScope,
  normalizeWhereScope,
  projectsScopeAllowsPersonalChats,
  type ComposioActionPolicy,
  type ComposioApprovalActionItem,
  type ComposioApprovalDecision,
  type ComposioApprovalRecord,
  type ComposioApprovalStatus,
  type ComposioApprovalTrigger,
  type ComposioCatalogEntry,
  type ComposioChatPolicyOverride,
  type ComposioConnectionRecord,
  type ComposioConnectionStatus,
  type ComposioDailySpendRow,
  type ComposioProjectsScope,
  type ComposioRateTier,
  type ComposioReadPolicy,
  type ComposioTierPolicy,
  type ComposioToolTier,
  type ComposioWhereMode,
  type ComposioWhereScope,
  type ProjectsScopeMode,
} from "./contract";

export type ComposioEnv = ComposioClientEnv & {
  DB: D1Database;
  CLERK_JWKS_URL: string;
  CLERK_ISSUER: string;
  CLERK_OAUTH_CLIENT_ID: string;
  WEB_CLIENT_ORIGIN?: string;
};

type ConnectionDbRow = {
  user_id: string;
  connection_id: string;
  toolkit_slug: string;
  label: string;
  account_hint: string | null;
  word_id?: string | null;
  hint_checked_at?: number | null;
  status: string;
  where_mode: string;
  where_machines_json: string;
  projects_mode?: string;
  projects_json?: string;
  personal_chats?: number;
  read_policy: string;
  write_policy: string;
  delete_policy: string;
  allowed_actions_json: string;
  created_at: number;
  updated_at: number;
};

type ChatOverrideDbRow = {
  user_id: string;
  chat_session_id: string;
  disabled_connections_json: string;
  disabled_toolkits_json: string;
  tier_overrides_json: string;
  updated_at: number;
};

type ApprovalDbRow = {
  request_id: string;
  user_id: string;
  chat_session_id: string;
  subject_id: string | null;
  machine_key: string | null;
  dedup_key: string;
  asked_by: string | null;
  trigger_kind: string;
  actions_json: string;
  status: string;
  decision_mode: string | null;
  consumed_at: number | null;
  expires_at: number | null;
  created_at: number;
  resolved_at: number | null;
};

const CATALOG_CACHE_TTL_MS = 24 * 60 * 60_000;
const TOOL_META_CACHE_TTL_MS = 7 * 24 * 60 * 60_000;

function parseJsonArray<T>(raw: string | null | undefined): T[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed as T[] : [];
  } catch {
    return [];
  }
}

function parseJsonRecord<T>(raw: string | null | undefined): Record<string, T> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed as Record<string, T>
      : {};
  } catch {
    return {};
  }
}

function asWhereMode(raw: string): ComposioWhereMode {
  return raw === "only" || raw === "except" ? raw : "everywhere";
}

function asProjectsMode(raw: string | undefined): ProjectsScopeMode {
  return raw === "only" || raw === "except" ? raw : "all";
}

function asReadPolicy(raw: string): ComposioReadPolicy {
  return raw === "off" ? "off" : "auto";
}

function asActionPolicy(raw: string): ComposioActionPolicy {
  return raw === "auto" || raw === "off" ? raw : "ask";
}

function asStatus(raw: string): ComposioConnectionStatus {
  if (raw === "active" || raw === "expired" || raw === "error" || raw === "revoked") return raw;
  return "initializing";
}

function mapConnectionRow(row: ConnectionDbRow): ComposioConnectionRecord {
  const projectsMode = asProjectsMode(row.projects_mode);
  const projects = normalizeProjectsScope({
    mode: projectsMode,
    projects: parseJsonArray<string>(row.projects_json),
    ...(row.personal_chats !== undefined && row.personal_chats !== null
      ? { personalChats: row.personal_chats !== 0 }
      : {}),
  });
  return {
    id: row.connection_id,
    toolkitSlug: row.toolkit_slug,
    label: row.label || row.account_hint || "",
    accountHint: row.account_hint,
    wordId: row.word_id ?? null,
    status: asStatus(row.status),
    where: {
      mode: asWhereMode(row.where_mode),
      machines: parseJsonArray<string>(row.where_machines_json),
    },
    projects,
    permissions: {
      read: asReadPolicy(row.read_policy),
      write: asActionPolicy(row.write_policy),
      delete: asActionPolicy(row.delete_policy),
    },
    allowedActions: parseJsonArray<string>(row.allowed_actions_json),
    permissionMode: "tiered",
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapApprovalRow(row: ApprovalDbRow, now = Date.now()): ComposioApprovalRecord {
  const expired = row.status === "pending" && row.expires_at != null && row.expires_at <= now;
  const status: ComposioApprovalStatus = expired
    ? "expired"
    : (row.status === "approved" || row.status === "denied" || row.status === "expired" ? row.status : "pending");
  const trigger: ComposioApprovalTrigger =
    row.trigger_kind === "routine" || row.trigger_kind === "webhook" || row.trigger_kind === "bot"
      ? row.trigger_kind
      : "person";
  return {
    requestId: row.request_id,
    chatSessionId: row.chat_session_id,
    subjectId: row.subject_id ?? null,
    machineKey: row.machine_key,
    askedBy: row.asked_by,
    trigger,
    actions: parseJsonArray<ComposioApprovalActionItem>(row.actions_json),
    status,
    decisionMode: row.decision_mode === "once" || row.decision_mode === "always_action" ? row.decision_mode : null,
    expiresAt: row.expires_at,
    createdAt: row.created_at,
    resolvedAt: row.resolved_at,
  };
}

function utcDayString(now = Date.now()): string {
  return new Date(now).toISOString().slice(0, 10);
}

function utcMonthString(now = Date.now()): string {
  return new Date(now).toISOString().slice(0, 7);
}

/** Check if a machine key belongs to a DAEX Cloud computer of this account. */
export async function isCloudMachineKey(db: D1Database, userId: string, machineKey: string | null): Promise<boolean> {
  if (!machineKey) return false;
  try {
    const row = await db.prepare("SELECT 1 AS hit FROM cloud_computers WHERE user_id = ? AND machine_key = ? LIMIT 1")
      .bind(userId, machineKey)
      .first<{ hit: number }>();
    return Boolean(row?.hit);
  } catch (error) {
    reportCloudFailure("composio.cloud_machine_check_failed", {
      userId,
      message: error instanceof Error ? error.message : "unknown",
    }, "composio");
    return false;
  }
}

export async function listConnections(db: D1Database, userId: string): Promise<ComposioConnectionRecord[]> {
  const rows = (await db.prepare(
    "SELECT * FROM composio_connections WHERE user_id = ? AND status != 'revoked' ORDER BY toolkit_slug ASC, created_at ASC",
  ).bind(userId).all<ConnectionDbRow>()).results ?? [];
  return rows.map(mapConnectionRow);
}

export async function getConnection(
  db: D1Database,
  userId: string,
  connectionId: string,
): Promise<ComposioConnectionRecord | null> {
  const row = await db.prepare(
    "SELECT * FROM composio_connections WHERE user_id = ? AND connection_id = ?",
  ).bind(userId, connectionId).first<ConnectionDbRow>();
  return row ? mapConnectionRow(row) : null;
}

export async function upsertInitializingConnection(
  db: D1Database,
  input: {
    userId: string;
    connectionId: string;
    toolkitSlug: string;
    label: string;
    where?: ComposioWhereScope;
    projects?: ComposioProjectsScope;
    permissions?: Partial<ComposioTierPolicy>;
    now?: number;
  },
): Promise<ComposioConnectionRecord> {
  const now = input.now ?? Date.now();
  const where = input.where ? normalizeWhereScope(input.where) : DEFAULT_WHERE_SCOPE;
  const projects = input.projects ? normalizeProjectsScope(input.projects) : DEFAULT_PROJECTS_SCOPE;
  const permissions: ComposioTierPolicy = {
    read: input.permissions?.read ? asReadPolicy(input.permissions.read) : DEFAULT_COMPOSIO_TIER_POLICY.read,
    write: input.permissions?.write ? asActionPolicy(input.permissions.write) : DEFAULT_COMPOSIO_TIER_POLICY.write,
    delete: input.permissions?.delete ? asActionPolicy(input.permissions.delete) : DEFAULT_COMPOSIO_TIER_POLICY.delete,
  };
  await db.prepare(`
    INSERT INTO composio_connections (
      user_id, connection_id, toolkit_slug, label, status,
      where_mode, where_machines_json,
      projects_mode, projects_json, personal_chats,
      read_policy, write_policy, delete_policy, allowed_actions_json,
      created_at, updated_at
    ) VALUES (?, ?, ?, ?, 'initializing', ?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, ?)
    ON CONFLICT(user_id, connection_id) DO UPDATE SET
      label = CASE WHEN excluded.label != '' THEN excluded.label ELSE composio_connections.label END,
      where_mode = CASE WHEN ? = 1 THEN excluded.where_mode ELSE composio_connections.where_mode END,
      where_machines_json = CASE WHEN ? = 1 THEN excluded.where_machines_json ELSE composio_connections.where_machines_json END,
      projects_mode = CASE WHEN ? = 1 THEN excluded.projects_mode ELSE composio_connections.projects_mode END,
      projects_json = CASE WHEN ? = 1 THEN excluded.projects_json ELSE composio_connections.projects_json END,
      personal_chats = CASE WHEN ? = 1 THEN excluded.personal_chats ELSE composio_connections.personal_chats END,
      read_policy = CASE WHEN ? = 1 THEN excluded.read_policy ELSE composio_connections.read_policy END,
      write_policy = CASE WHEN ? = 1 THEN excluded.write_policy ELSE composio_connections.write_policy END,
      delete_policy = CASE WHEN ? = 1 THEN excluded.delete_policy ELSE composio_connections.delete_policy END,
      updated_at = excluded.updated_at
  `).bind(
    input.userId,
    input.connectionId,
    input.toolkitSlug,
    input.label,
    where.mode,
    JSON.stringify(where.machines),
    projects.mode,
    JSON.stringify(projects.projects),
    projectsScopeAllowsPersonalChats(projects) ? 1 : 0,
    permissions.read,
    permissions.write,
    permissions.delete,
    now,
    now,
    input.where ? 1 : 0,
    input.where ? 1 : 0,
    input.projects ? 1 : 0,
    input.projects ? 1 : 0,
    input.projects ? 1 : 0,
    input.permissions?.read ? 1 : 0,
    input.permissions?.write ? 1 : 0,
    input.permissions?.delete ? 1 : 0,
  ).run();
  return (await getConnection(db, input.userId, input.connectionId))!;
}

/** An account still unnamed after a lookup is asked for again after this long. */
const ACCOUNT_HINT_RETRY_MS = 60 * 60_000;

/**
 * Save the account names a tool search answered, matched by the id it gives
 * agents. A name the person typed stays; a label that was only the old hint
 * follows the new one.
 */
async function saveAccountHints(
  db: D1Database,
  userId: string,
  accounts: readonly ComposioAccountStatus[],
): Promise<void> {
  for (const { id, hint } of accounts) {
    if (!hint) continue;
    await db.prepare(`
      UPDATE composio_connections
      SET label = CASE WHEN label = account_hint THEN '' ELSE label END, account_hint = ?, updated_at = ?
      WHERE user_id = ? AND (word_id = ? OR connection_id = ?) AND account_hint IS NOT ?
    `).bind(hint, Date.now(), userId, id, id, hint).run();
  }
}

/** Look up which account each active connection is, once per connection. */
async function fillAccountHints(env: ComposioEnv, userId: string): Promise<void> {
  const now = Date.now();
  const due = (await env.DB.prepare(`
    SELECT DISTINCT toolkit_slug FROM composio_connections
    WHERE user_id = ? AND status = 'active'
      AND (hint_checked_at IS NULL OR (account_hint IS NULL AND hint_checked_at < ?))
  `).bind(userId, now - ACCOUNT_HINT_RETRY_MS).all<{ toolkit_slug: string }>()).results ?? [];
  if (due.length === 0) return;
  const toolkits = due.map((row) => row.toolkit_slug);
  // Marked first, so a lookup that fails or finds nobody is not repeated on every read.
  await env.DB.prepare(`
    UPDATE composio_connections SET hint_checked_at = ?
    WHERE user_id = ? AND status = 'active' AND toolkit_slug IN (${toolkits.map(() => "?").join(", ")})
  `).bind(now, userId, ...toolkits).run();
  try {
    const session = await createComposioSession(env, { userId, toolkits });
    for (let at = 0; at < toolkits.length; at += MAX_SEARCH_QUERIES) {
      const accounts = await fetchComposioAccountHints(env, session.sessionId, toolkits.slice(at, at + MAX_SEARCH_QUERIES));
      await saveAccountHints(env.DB, userId, accounts);
    }
  } catch (error) {
    // The list still answers; those accounts keep the name they have.
    reportCloudFailure("composio.account_hint_failed", {
      userId,
      toolkits: toolkits.join(","),
      message: error instanceof Error ? error.message : "unknown",
    }, "composio");
  }
}

/**
 * Reconcile local connection rows against Composio's live `connected_accounts`
 * list for this user (updates `initializing -> active`, pulls account hints,
 * records newly active connections in `composio_usage_days`, and drops stale
 * rows Composio no longer holds).
 */
export async function syncConnectionsFromComposio(
  env: ComposioEnv,
  userId: string,
): Promise<ComposioConnectionRecord[]> {
  if (!composioApiKey(env)) return listConnections(env.DB, userId);
  const { items: remote, complete } = await listRemoteComposioAccounts(env, userId);
  const existing = await listConnections(env.DB, userId);
  const byId = new Map(existing.map((c) => [c.id, c]));
  const now = Date.now();
  const day = utcDayString(now);
  let sessionsDirty = false;

  for (const item of remote) {
    const prev = byId.get(item.id);
    if (!prev) {
      await env.DB.prepare(`
        INSERT OR IGNORE INTO composio_connections (
          user_id, connection_id, toolkit_slug, label, account_hint, word_id, status,
          where_mode, where_machines_json,
          read_policy, write_policy, delete_policy, allowed_actions_json,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'everywhere', '[]', ?, ?, ?, '[]', ?, ?)
      `).bind(
        userId,
        item.id,
        item.toolkitSlug,
        item.alias ?? "",
        item.accountHint,
        item.wordId ?? "",
        item.status,
        DEFAULT_COMPOSIO_TIER_POLICY.read,
        DEFAULT_COMPOSIO_TIER_POLICY.write,
        DEFAULT_COMPOSIO_TIER_POLICY.delete,
        now,
        now,
      ).run();
      if (item.status === "active") {
        sessionsDirty = true;
        await recordNewConnectionUsage(env.DB, userId, item.toolkitSlug, day);
      }
      continue;
    }

    const becameActive = prev.status !== "active" && item.status === "active";
    const statusChanged = prev.status !== item.status;
    // An answer without the id keeps the one already read.
    const wordId = item.wordId ?? prev.wordId ?? "";
    // The looked-up name (`fillAccountHints`) is the better one, so it stays.
    const hintFound = Boolean(item.accountHint && !prev.accountHint);
    const named = Boolean(item.alias && !prev.label);
    if (statusChanged || hintFound || named || wordId !== prev.wordId) {
      await env.DB.prepare(`
        UPDATE composio_connections
        SET status = ?, account_hint = COALESCE(account_hint, ?), word_id = ?,
          label = CASE WHEN label = '' THEN ? ELSE label END, updated_at = ?
        WHERE user_id = ? AND connection_id = ?
      `).bind(item.status, item.accountHint, wordId, item.alias ?? "", now, userId, item.id).run();
      if (statusChanged) sessionsDirty = true;
      if (becameActive) await recordNewConnectionUsage(env.DB, userId, item.toolkitSlug, day);
    }
  }

  // Mark rows as revoked/gone only when we fetched every remote page (never prune on a truncated page cap).
  if (complete) {
    const remoteIds = new Set(remote.map((r) => r.id));
    for (const local of existing) {
      if (remoteIds.has(local.id)) continue;
      if (local.status === "initializing" && now - local.createdAt < 15 * 60_000) continue;
      await env.DB.prepare("DELETE FROM composio_connections WHERE user_id = ? AND connection_id = ?")
        .bind(userId, local.id).run();
      sessionsDirty = true;
    }
  }

  if (sessionsDirty) {
    await invalidateUserSessions(env.DB, userId);
  }
  await fillAccountHints(env, userId);
  return listConnections(env.DB, userId);
}

export async function updateConnectionSettings(
  db: D1Database,
  userId: string,
  connectionId: string,
  patch: {
    label?: string;
    where?: ComposioWhereScope;
    projects?: ComposioProjectsScope;
    permissions?: Partial<ComposioTierPolicy>;
    allowedActions?: string[];
  },
  options?: { invalidateAlwaysGrants?: boolean },
): Promise<ComposioConnectionRecord | null> {
  const current = await getConnection(db, userId, connectionId);
  if (!current) return null;
  const now = Date.now();
  const label = patch.label !== undefined ? patch.label.trim().slice(0, 80) : current.label;
  const where: ComposioWhereScope = patch.where
    ? normalizeWhereScope(patch.where)
    : current.where;
  const projects: ComposioProjectsScope = patch.projects
    ? normalizeProjectsScope(patch.projects)
    : current.projects;
  const permissions: ComposioTierPolicy = {
    read: patch.permissions?.read ? asReadPolicy(patch.permissions.read) : current.permissions.read,
    write: patch.permissions?.write ? asActionPolicy(patch.permissions.write) : current.permissions.write,
    delete: patch.permissions?.delete ? asActionPolicy(patch.permissions.delete) : current.permissions.delete,
  };
  const allowedActions = patch.allowedActions !== undefined
    ? [...new Set(patch.allowedActions.filter((a) => typeof a === "string" && a.trim()).map((a) => a.trim().toUpperCase()).slice(0, 200))]
    : current.allowedActions;

  await db.prepare(`
    UPDATE composio_connections
    SET label = ?, where_mode = ?, where_machines_json = ?,
        projects_mode = ?, projects_json = ?, personal_chats = ?,
        read_policy = ?, write_policy = ?, delete_policy = ?,
        allowed_actions_json = ?, updated_at = ?
    WHERE user_id = ? AND connection_id = ?
  `).bind(
    label,
    where.mode,
    JSON.stringify(where.machines),
    projects.mode,
    JSON.stringify(projects.projects),
    projectsScopeAllowsPersonalChats(projects) ? 1 : 0,
    permissions.read,
    permissions.write,
    permissions.delete,
    JSON.stringify(allowedActions),
    now,
    userId,
    connectionId,
  ).run();

  // Invalidate cached Composio sessions immediately so tier / read-only / Where changes take effect on running chats!
  await invalidateUserSessions(db, userId);
  if (
    options?.invalidateAlwaysGrants !== false
    && (patch.allowedActions !== undefined || patch.permissions !== undefined)
  ) {
    // Removing or changing saved permissions invalidates unconsumed `always_action` grants
    // involving this connection so a revoked action cannot replay without affecting other apps.
    const pendingGrants = (await db.prepare(`
      SELECT request_id, actions_json FROM composio_approvals
      WHERE user_id = ? AND status = 'approved' AND decision_mode = 'always_action' AND consumed_at IS NULL
    `).bind(userId).all<{ request_id: string; actions_json: string }>()).results ?? [];
    for (const grant of pendingGrants) {
      const actions = parseJsonArray<ComposioApprovalActionItem>(grant.actions_json);
      if (actions.some((a) => a.connectionId === connectionId)) {
        await db.prepare("UPDATE composio_approvals SET consumed_at = ? WHERE request_id = ? AND consumed_at IS NULL")
          .bind(now, grant.request_id).run();
      }
    }
  }
  return getConnection(db, userId, connectionId);
}

export async function removeConnection(
  env: ComposioEnv,
  userId: string,
  connectionId: string,
): Promise<boolean> {
  const existing = await getConnection(env.DB, userId, connectionId);
  if (!existing) return false;
  if (composioApiKey(env)) {
    await deleteRemoteComposioAccount(env, connectionId);
  }
  await env.DB.prepare("DELETE FROM composio_connections WHERE user_id = ? AND connection_id = ?")
    .bind(userId, connectionId).run();
  await invalidateUserSessions(env.DB, userId);
  return true;
}

export async function invalidateUserSessions(db: D1Database, userId: string): Promise<void> {
  await db.prepare("DELETE FROM composio_sessions WHERE user_id = ?").bind(userId).run();
}

export async function getOrCreateScopedSession(
  env: ComposioEnv,
  input: {
    userId: string;
    toolkits: string[];
    readOnly: boolean;
    requireExplicitAccount: boolean;
  },
): Promise<{ sessionId: string; mcpUrl: string }> {
  const sorted = [...new Set(input.toolkits.map((t) => t.toLowerCase()))].sort();
  const scopeHash = (await sha256Hex(
    JSON.stringify({ toolkits: sorted, readOnly: input.readOnly, explicit: input.requireExplicitAccount }),
  )).slice(0, 32);
  const now = Date.now();
  const cached = await env.DB.prepare(
    "SELECT session_id, mcp_url FROM composio_sessions WHERE user_id = ? AND scope_hash = ?",
  ).bind(input.userId, scopeHash).first<{ session_id: string; mcp_url: string }>();
  if (cached) {
    await env.DB.prepare("UPDATE composio_sessions SET last_used_at = ? WHERE user_id = ? AND scope_hash = ?")
      .bind(now, input.userId, scopeHash).run();
    return { sessionId: cached.session_id, mcpUrl: cached.mcp_url };
  }
  const created = await createComposioSession(env, {
    userId: input.userId,
    toolkits: sorted,
    readOnly: input.readOnly,
    requireExplicitAccount: input.requireExplicitAccount,
  });
  await env.DB.prepare(`
    INSERT OR REPLACE INTO composio_sessions (
      user_id, scope_hash, session_id, mcp_url, toolkits_json, read_only, created_at, last_used_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).bind(
    input.userId,
    scopeHash,
    created.sessionId,
    created.mcpUrl,
    JSON.stringify(sorted),
    input.readOnly ? 1 : 0,
    now,
    now,
  ).run();
  return created;
}

/* ---- Per-chat / per-bot stricter-only overrides ---- */

export async function getChatPolicyOverride(
  db: D1Database,
  userId: string,
  chatSessionId: string,
): Promise<ComposioChatPolicyOverride> {
  const row = await db.prepare(
    "SELECT * FROM composio_chat_overrides WHERE user_id = ? AND chat_session_id = ?",
  ).bind(userId, chatSessionId).first<ChatOverrideDbRow>();
  if (!row) {
    return {
      chatSessionId,
      disabledConnections: [],
      disabledToolkits: [],
      tierOverrides: {},
      updatedAt: 0,
    };
  }
  return {
    chatSessionId: row.chat_session_id,
    disabledConnections: parseJsonArray<string>(row.disabled_connections_json),
    disabledToolkits: parseJsonArray<string>(row.disabled_toolkits_json),
    tierOverrides: parseJsonRecord<Partial<ComposioTierPolicy>>(row.tier_overrides_json),
    updatedAt: row.updated_at,
  };
}

export async function saveChatPolicyOverride(
  db: D1Database,
  userId: string,
  chatSessionId: string,
  input: {
    disabledConnections?: string[];
    disabledToolkits?: string[];
    tierOverrides?: Record<string, Partial<ComposioTierPolicy>>;
  },
): Promise<ComposioChatPolicyOverride> {
  const now = Date.now();
  const disabledConnections = [...new Set((input.disabledConnections ?? []).filter((s) => typeof s === "string" && s.trim()))];
  const disabledToolkits = [...new Set((input.disabledToolkits ?? []).filter((s) => typeof s === "string" && s.trim()).map((s) => s.toLowerCase()))];
  const tierOverrides: Record<string, Partial<ComposioTierPolicy>> = {};
  for (const [connId, policy] of Object.entries(input.tierOverrides ?? {})) {
    if (!policy || typeof policy !== "object") continue;
    const clean: Partial<ComposioTierPolicy> = {};
    if (policy.read === "off" || policy.read === "auto") clean.read = policy.read;
    if (policy.write === "ask" || policy.write === "off" || policy.write === "auto") clean.write = policy.write;
    if (policy.delete === "ask" || policy.delete === "off" || policy.delete === "auto") clean.delete = policy.delete;
    if (Object.keys(clean).length) tierOverrides[connId] = clean;
  }
  await db.prepare(`
    INSERT INTO composio_chat_overrides (
      user_id, chat_session_id, disabled_connections_json, disabled_toolkits_json, tier_overrides_json, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(user_id, chat_session_id) DO UPDATE SET
      disabled_connections_json = excluded.disabled_connections_json,
      disabled_toolkits_json = excluded.disabled_toolkits_json,
      tier_overrides_json = CASE WHEN ? THEN excluded.tier_overrides_json ELSE tier_overrides_json END,
      updated_at = excluded.updated_at
  `).bind(
    userId,
    chatSessionId,
    JSON.stringify(disabledConnections),
    JSON.stringify(disabledToolkits),
    JSON.stringify(tierOverrides),
    now,
    // A switch sends only its lists: the account's "ask" and "off" rules stay.
    input.tierOverrides ? 1 : 0,
  ).run();
  return getChatPolicyOverride(db, userId, chatSessionId);
}

/* ---- Tool safety-tier lookup + cache ---- */

export async function resolveToolTier(
  env: ComposioEnv,
  toolSlug: string,
): Promise<{ toolkitSlug: string; tier: ComposioToolTier }> {
  const upper = toolSlug.trim().toUpperCase();
  const now = Date.now();
  const cached = await env.DB.prepare(
    "SELECT toolkit_slug, tags_json, tier, fetched_at FROM composio_tool_tier_cache WHERE tool_slug = ?",
  ).bind(upper).first<{ toolkit_slug: string; tags_json: string; tier: string; fetched_at: number }>();
  if (cached && now - cached.fetched_at < TOOL_META_CACHE_TTL_MS) {
    const tier: ComposioToolTier = cached.tier === "read" || cached.tier === "delete" ? cached.tier : "write";
    return { toolkitSlug: cached.toolkit_slug, tier };
  }
  if (composioApiKey(env)) {
    const fetched = await fetchComposioToolMeta(env, upper).catch((error: unknown) => {
      reportCloudFailure("composio.tool_meta_fetch_failed", {
        toolSlug: upper,
        message: error instanceof Error ? error.message : "unknown",
      }, "composio");
      return null;
    });
    if (fetched) {
      await env.DB.prepare(`
        INSERT OR REPLACE INTO composio_tool_tier_cache (tool_slug, toolkit_slug, tags_json, tier, fetched_at)
        VALUES (?, ?, ?, ?, ?)
      `).bind(upper, fetched.toolkitSlug, JSON.stringify(fetched.tags), fetched.tier, now).run();
      return { toolkitSlug: fetched.toolkitSlug, tier: fetched.tier };
    }
  }
  const fallbackToolkit = upper.split("_")[0]?.toLowerCase() ?? "";
  return { toolkitSlug: fallbackToolkit, tier: classifyComposioToolTier(upper, null) };
}

/* ---- Durable approvals (deduped, 30m background expiry, consume-once) ---- */

export async function computeApprovalDedupKey(input: {
  userId: string;
  chatSessionId: string;
  tools: Array<{ connectionId: string; toolSlug: string; gated?: boolean; arguments: Record<string, unknown> }>;
}): Promise<string> {
  const canonical = input.tools.map((t) => ({
    id: t.connectionId.trim(),
    s: t.toolSlug.trim().toUpperCase(),
    g: t.gated !== false,
    a: sortKeysDeep(t.arguments ?? {}),
  }));
  return (await sha256Hex(JSON.stringify({ u: input.userId, c: input.chatSessionId, t: canonical }))).slice(0, 40);
}

function sortKeysDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeysDeep);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      out[key] = sortKeysDeep((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}

/**
 * Check if an exact approved (unconsumed) approval exists for this batch, and
 * atomically consume it so the retry passes exactly once.
 */
export async function consumeApprovedApproval(
  db: D1Database,
  userId: string,
  dedupKey: string,
): Promise<boolean> {
  const now = Date.now();
  const row = await db.prepare(`
    SELECT request_id FROM composio_approvals
    WHERE user_id = ? AND dedup_key = ? AND status = 'approved' AND decision_mode IN ('once', 'always_action') AND consumed_at IS NULL
    ORDER BY resolved_at DESC LIMIT 1
  `).bind(userId, dedupKey).first<{ request_id: string }>();
  if (!row) return false;
  const updated = await db.prepare(
    "UPDATE composio_approvals SET consumed_at = ? WHERE request_id = ? AND consumed_at IS NULL",
  ).bind(now, row.request_id).run();
  return (updated.meta?.changes ?? 0) === 1;
}

/** Find an existing live pending approval for the same dedupKey, or create a new one. */
export async function findOrCreatePendingApproval(
  db: D1Database,
  input: {
    userId: string;
    chatSessionId: string;
    subjectId?: string | null;
    machineKey: string | null;
    dedupKey: string;
    askedBy: string | null;
    trigger: ComposioApprovalTrigger;
    actions: ComposioApprovalActionItem[];
  },
): Promise<{ record: ComposioApprovalRecord; created: boolean }> {
  const now = Date.now();
  const existing = await db.prepare(`
    SELECT * FROM composio_approvals
    WHERE user_id = ? AND dedup_key = ? AND status = 'pending'
    ORDER BY created_at DESC LIMIT 1
  `).bind(input.userId, input.dedupKey).first<ApprovalDbRow>();
  if (existing) {
    if (existing.expires_at == null || existing.expires_at > now) {
      return { record: mapApprovalRow(existing, now), created: false };
    }
    await db.prepare("UPDATE composio_approvals SET status = 'expired', resolved_at = ? WHERE request_id = ? AND status = 'pending'")
      .bind(now, existing.request_id).run();
  }
  const requestId = `cap_${crypto.randomUUID().replace(/-/g, "").slice(0, 24)}`;
  const expiresAt = input.trigger === "person" ? null : now + COMPOSIO_BACKGROUND_APPROVAL_TTL_MS;
  try {
    await db.prepare(`
      INSERT INTO composio_approvals (
        request_id, user_id, chat_session_id, subject_id, machine_key, dedup_key, asked_by,
        trigger_kind, actions_json, status, expires_at, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)
    `).bind(
      requestId,
      input.userId,
      input.chatSessionId,
      input.subjectId ?? null,
      input.machineKey,
      input.dedupKey,
      input.askedBy,
      input.trigger,
      JSON.stringify(input.actions),
      expiresAt,
      now,
    ).run();
    const created = await db.prepare("SELECT * FROM composio_approvals WHERE request_id = ?")
      .bind(requestId).first<ApprovalDbRow>();
    return { record: mapApprovalRow(created!, now), created: true };
  } catch {
    // Concurrent insert hit idx_composio_approvals_pending_dedup -> return the winning pending row.
    const raced = await db.prepare(`
      SELECT * FROM composio_approvals
      WHERE user_id = ? AND dedup_key = ? AND status = 'pending'
      ORDER BY created_at DESC LIMIT 1
    `).bind(input.userId, input.dedupKey).first<ApprovalDbRow>();
    if (raced) return { record: mapApprovalRow(raced, now), created: false };
    throw new Error("composio_approval_insert_failed");
  }
}

export async function listApprovals(
  db: D1Database,
  userId: string,
  filter?: { chatSessionId?: string | null; subjectId?: string | null; status?: ComposioApprovalStatus | null; limit?: number },
): Promise<ComposioApprovalRecord[]> {
  const now = Date.now();
  const limit = Math.min(Math.max(filter?.limit ?? 50, 1), 100);
  const clauses = ["user_id = ?"];
  const binds: Array<string | number> = [userId];
  if (filter?.subjectId) {
    clauses.push("(subject_id = ? OR chat_session_id = ?)");
    binds.push(filter.subjectId, filter.subjectId);
  } else if (filter?.chatSessionId) {
    clauses.push("chat_session_id = ?");
    binds.push(filter.chatSessionId);
  }
  if (filter?.status) {
    clauses.push("status = ?");
    binds.push(filter.status);
  }
  binds.push(limit);
  const rows = (await db.prepare(
    `SELECT * FROM composio_approvals WHERE ${clauses.join(" AND ")} ORDER BY created_at DESC LIMIT ?`,
  ).bind(...binds).all<ApprovalDbRow>()).results ?? [];
  return rows.map((row) => mapApprovalRow(row, now));
}

export async function resolveApproval(
  db: D1Database,
  userId: string,
  requestId: string,
  decision: ComposioApprovalDecision,
): Promise<ComposioApprovalRecord | null> {
  const now = Date.now();
  const existing = await db.prepare(
    "SELECT * FROM composio_approvals WHERE request_id = ? AND user_id = ?",
  ).bind(requestId, userId).first<ApprovalDbRow>();
  if (!existing) return null;
  if (existing.status !== "pending") return mapApprovalRow(existing, now);
  if (existing.expires_at != null && existing.expires_at <= now) {
    await db.prepare("UPDATE composio_approvals SET status = 'expired', resolved_at = ? WHERE request_id = ?")
      .bind(now, requestId).run();
    const expiredRow = await db.prepare("SELECT * FROM composio_approvals WHERE request_id = ?")
      .bind(requestId).first<ApprovalDbRow>();
    return mapApprovalRow(expiredRow!, now);
  }

  const nextStatus: ComposioApprovalStatus = decision === "deny" ? "denied" : "approved";
  const decisionMode = decision === "always_allow_action" ? "always_action" : decision === "allow_once" ? "once" : null;
  const parsedActions = decision === "always_allow_action"
    ? parseJsonArray<ComposioApprovalActionItem>(existing.actions_json)
    : [];
  const res = await db.prepare(`
    UPDATE composio_approvals
    SET status = ?, decision_mode = ?, resolved_at = ?
    WHERE request_id = ? AND user_id = ? AND status = 'pending' AND (expires_at IS NULL OR expires_at > ?)
  `).bind(nextStatus, decisionMode, now, requestId, userId, now).run();

  if ((res.meta?.changes ?? 0) === 1 && decision === "always_allow_action") {
    const byConnection = new Map<string, Set<string>>();
    for (const action of parsedActions) {
      if (!action.connectionId) continue;
      let set = byConnection.get(action.connectionId);
      if (!set) {
        set = new Set();
        byConnection.set(action.connectionId, set);
      }
      set.add(action.toolSlug.trim().toUpperCase());
    }
    let allSaved = byConnection.size > 0;
    for (const [connId, slugs] of byConnection.entries()) {
      const conn = await getConnection(db, userId, connId);
      if (!conn) {
        allSaved = false;
        continue;
      }
      const merged = [...new Set([...conn.allowedActions, ...slugs])];
      const saved = await updateConnectionSettings(db, userId, connId, { allowedActions: merged }, { invalidateAlwaysGrants: false });
      const savedSet = new Set(saved?.allowedActions ?? []);
      for (const slug of slugs) {
        if (!savedSet.has(slug)) allSaved = false;
      }
    }
    // Consume the grant immediately when every approved action persisted to `allowedActions`
    // and no stricter per-chat `ask` override ignores `allowedActions`; otherwise keep a single
    // retry grant (for tightened chats or connections already at the 200-action cap).
    const policyKey = existing.subject_id?.trim() || existing.chat_session_id;
    const chatOverride = policyKey ? await getChatPolicyOverride(db, userId, policyKey) : null;
    const tightenedByChat = parsedActions.some((action) => {
      if (action.tier === "read" || !action.connectionId) return false;
      const override = chatOverride?.tierOverrides[action.connectionId];
      return override?.[action.tier] === "ask";
    });
    if (allSaved && !tightenedByChat) {
      await db.prepare("UPDATE composio_approvals SET consumed_at = ? WHERE request_id = ? AND consumed_at IS NULL")
        .bind(now, requestId).run();
    }
  }

  const updated = await db.prepare("SELECT * FROM composio_approvals WHERE request_id = ?")
    .bind(requestId).first<ApprovalDbRow>();
  return updated ? mapApprovalRow(updated, now) : null;
}

/* ---- Catalog cache ---- */

export async function getManagedCatalog(env: ComposioEnv): Promise<ComposioCatalogEntry[]> {
  const now = Date.now();
  const cached = await env.DB.prepare("SELECT items_json, fetched_at FROM composio_catalog_cache WHERE id = 1")
    .first<{ items_json: string; fetched_at: number }>();
  if (cached && now - cached.fetched_at < CATALOG_CACHE_TTL_MS) {
    return parseJsonArray<ComposioCatalogEntry>(cached.items_json);
  }
  if (!composioApiKey(env)) return cached ? parseJsonArray<ComposioCatalogEntry>(cached.items_json) : [];
  try {
    const items = await fetchManagedOAuthCatalog(env);
    if (items.length > 0) {
      await env.DB.prepare("INSERT OR REPLACE INTO composio_catalog_cache (id, items_json, fetched_at) VALUES (1, ?, ?)")
        .bind(JSON.stringify(items), now).run();
      return items;
    }
  } catch (error) {
    reportCloudFailure("composio.catalog_refresh_failed", {
      message: error instanceof Error ? error.message : "unknown",
    }, "composio");
  }
  return cached ? parseJsonArray<ComposioCatalogEntry>(cached.items_json) : [];
}

/* ---- Invisible runaway-loop guard + silent daily spend rollups + Hobby cap Sentry alerts ---- */

/** Returns true if allowed, false if this account triggered the runaway-loop guard (>300 calls in 5 min). */
export async function checkRunawayBurst(db: D1Database, userId: string, count: number): Promise<boolean> {
  const now = Date.now();
  const windowStart = Math.floor(now / COMPOSIO_BURST_WINDOW_MS) * COMPOSIO_BURST_WINDOW_MS;
  await db.prepare(`
    INSERT INTO composio_burst_windows (user_id, window_start, calls) VALUES (?, ?, ?)
    ON CONFLICT(user_id, window_start) DO UPDATE SET calls = calls + excluded.calls
  `).bind(userId, windowStart, count).run();
  const row = await db.prepare(
    "SELECT calls FROM composio_burst_windows WHERE user_id = ? AND window_start = ?",
  ).bind(userId, windowStart).first<{ calls: number }>();
  if ((row?.calls ?? 0) > COMPOSIO_BURST_MAX_CALLS) {
    reportCloudFailure("composio.runaway_loop_paused", {
      userId,
      callsIn5m: row?.calls ?? count,
    }, "composio");
    return false;
  }
  return true;
}

export async function recordToolCallUsage(
  db: D1Database,
  input: { userId: string; toolkitSlug: string; calls: number; now?: number },
): Promise<void> {
  const now = input.now ?? Date.now();
  const day = utcDayString(now);
  const rateTier = composioRateTierForSlug(input.toolkitSlug);
  const costMicros = COMPOSIO_RATE_MICROS[rateTier] * input.calls;
  await db.prepare(`
    INSERT INTO composio_usage_days (day, user_id, toolkit_slug, rate_tier, calls, new_connections, cost_micros)
    VALUES (?, ?, ?, ?, ?, 0, ?)
    ON CONFLICT(day, user_id, toolkit_slug, rate_tier) DO UPDATE SET
      calls = calls + excluded.calls,
      cost_micros = cost_micros + excluded.cost_micros
  `).bind(day, input.userId, input.toolkitSlug.toLowerCase(), rateTier, input.calls, costMicros).run();

  // Check silent monthly Hobby cap thresholds (50%, 80%, 95%) — alerts owner in Sentry once per threshold per month.
  const month = utcMonthString(now);
  const monthStart = `${month}-01`;
  const totals = await db.prepare(
    "SELECT COALESCE(SUM(calls), 0) AS total_calls FROM composio_usage_days WHERE day >= ?",
  ).bind(monthStart).first<{ total_calls: number }>();
  const totalCalls = totals?.total_calls ?? 0;
  for (const pct of COMPOSIO_CAP_ALERT_THRESHOLDS) {
    if (totalCalls < Math.floor((COMPOSIO_HOBBY_MONTHLY_MANAGED_CAP * pct) / 100)) continue;
    const inserted = await db.prepare(
      "INSERT OR IGNORE INTO composio_cap_alerts (month, threshold_pct, alerted_at) VALUES (?, ?, ?)",
    ).bind(month, pct, now).run();
    if ((inserted.meta?.changes ?? 0) === 1) {
      reportCloudFailure("composio.monthly_cap_threshold", {
        month,
        thresholdPct: pct,
        totalCalls,
        hobbyCap: COMPOSIO_HOBBY_MONTHLY_MANAGED_CAP,
      }, "composio");
    }
  }
}

async function recordNewConnectionUsage(
  db: D1Database,
  userId: string,
  toolkitSlug: string,
  day: string,
): Promise<void> {
  const rateTier = composioRateTierForSlug(toolkitSlug);
  await db.prepare(`
    INSERT INTO composio_usage_days (day, user_id, toolkit_slug, rate_tier, calls, new_connections, cost_micros)
    VALUES (?, ?, ?, ?, 0, 1, ?)
    ON CONFLICT(day, user_id, toolkit_slug, rate_tier) DO UPDATE SET
      new_connections = new_connections + 1,
      cost_micros = cost_micros + excluded.cost_micros
  `).bind(day, userId, toolkitSlug.toLowerCase(), rateTier, COMPOSIO_MANAGED_CONNECTION_MICROS).run();
}

/**
 * Daily spend & call summary for the owner's `spend-and-alerts` digest.
 * Returns one row per UTC day with total calls, new managed connections,
 * estimated cost in micros, and per-tier breakdown.
 */
export async function composioDailySpend(db: D1Database, sinceDay: string): Promise<ComposioDailySpendRow[]> {
  const rows = (await db.prepare(`
    SELECT day, rate_tier,
           COALESCE(SUM(calls), 0) AS calls,
           COALESCE(SUM(new_connections), 0) AS new_connections,
           COALESCE(SUM(cost_micros), 0) AS cost_micros
    FROM composio_usage_days
    WHERE day >= ?
    GROUP BY day, rate_tier
    ORDER BY day DESC
  `).bind(sinceDay).all<{
    day: string;
    rate_tier: string;
    calls: number;
    new_connections: number;
    cost_micros: number;
  }>()).results ?? [];

  const byDay = new Map<string, ComposioDailySpendRow>();
  for (const row of rows) {
    let entry = byDay.get(row.day);
    if (!entry) {
      entry = {
        day: row.day,
        calls: 0,
        newConnections: 0,
        costMicros: 0,
        byTier: {
          tier_001: { calls: 0, costMicros: 0 },
          tier_0002: { calls: 0, costMicros: 0 },
          tier_00005: { calls: 0, costMicros: 0 },
          tier_00003: { calls: 0, costMicros: 0 },
        },
      };
      byDay.set(row.day, entry);
    }
    const tier: ComposioRateTier =
      row.rate_tier === "tier_001" || row.rate_tier === "tier_0002" || row.rate_tier === "tier_00003"
        ? row.rate_tier
        : "tier_00005";
    entry.calls += row.calls;
    entry.newConnections += row.new_connections;
    entry.costMicros += row.cost_micros;
    entry.byTier[tier].calls += row.calls;
    entry.byTier[tier].costMicros += row.cost_micros;
  }
  return [...byDay.values()];
}

/* ---- Cron cleanup & account erasure ---- */

export async function runComposioCronCleanup(db: D1Database, now = Date.now()): Promise<void> {
  // Expire overdue background approvals.
  await db.prepare(`
    UPDATE composio_approvals
    SET status = 'expired', resolved_at = ?
    WHERE status = 'pending' AND expires_at IS NOT NULL AND expires_at <= ?
  `).bind(now, now).run();
  // Prune burst windows older than 1 hour and resolved approvals older than 14 days.
  await db.prepare("DELETE FROM composio_burst_windows WHERE window_start < ?")
    .bind(now - 60 * 60_000).run();
  await db.prepare("DELETE FROM composio_approvals WHERE status != 'pending' AND created_at < ?")
    .bind(now - 14 * 24 * 60 * 60_000).run();
}

/** Called from `accountErasure.ts` when a DAEX account is deleted. */
export async function deleteComposioAccount(
  env: ComposioClientEnv & { DB: D1Database },
  userId: string,
): Promise<void> {
  const connections = await listConnections(env.DB, userId);
  if (composioApiKey(env)) {
    for (const conn of connections) {
      await deleteRemoteComposioAccount(env, conn.id).catch((error: unknown) => {
        reportCloudFailure("composio.erasure_remote_revoke_failed", {
          userId,
          connectionId: conn.id,
          message: error instanceof Error ? error.message : "unknown",
        }, "composio");
      });
    }
  }
  await env.DB.batch([
    env.DB.prepare("DELETE FROM composio_connections WHERE user_id = ?").bind(userId),
    env.DB.prepare("DELETE FROM composio_chat_overrides WHERE user_id = ?").bind(userId),
    env.DB.prepare("DELETE FROM composio_sessions WHERE user_id = ?").bind(userId),
    env.DB.prepare("DELETE FROM composio_approvals WHERE user_id = ?").bind(userId),
    env.DB.prepare("DELETE FROM composio_burst_windows WHERE user_id = ?").bind(userId),
    env.DB.prepare("DELETE FROM composio_usage_days WHERE user_id = ?").bind(userId),
  ]);
}
