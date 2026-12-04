/**
 * Shared contract for DAEX's Composio Platform connections, per-machine Where
 * scoping, 3-tier Read / Write / Delete policies, per-chat/bot stricter-only
 * overrides, durable approval records, and daily spend rollups.
 *
 * Pure types and deterministic helpers only: zero Worker runtime imports, so
 * desktop, CLI brain, web client, and iOS can mirror or import directly.
 */

import {
  DAEX_CLOUD_WHERE_KEY,
  DEFAULT_PROJECTS_SCOPE,
  DEFAULT_WHERE_SCOPE,
  normalizeProjectsScope,
  normalizeWhereScope,
  projectsAllowsProject,
  projectsScopeAllowsPersonalChats,
  whereAllowsMachine,
  type ProjectsScope,
  type ProjectsScopeMode,
  type WhereMode,
  type WhereScope,
} from "../whereScope";

export {
  DAEX_CLOUD_WHERE_KEY,
  DEFAULT_PROJECTS_SCOPE,
  DEFAULT_WHERE_SCOPE,
  normalizeProjectsScope,
  normalizeWhereScope,
  projectsAllowsProject,
  projectsScopeAllowsPersonalChats,
  whereAllowsMachine,
  type ProjectsScope,
  type ProjectsScopeMode,
  type WhereMode,
  type WhereScope,
};
export type ComposioWhereMode = WhereMode;
export type ComposioWhereScope = WhereScope;
export type ComposioProjectsScope = ProjectsScope;

export const COMPOSIO_PATHS = {
  root: "/composio",
  catalog: "/composio/catalog",
  connections: "/composio/connections",
  connect: "/composio/connections/connect",
  callback: "/composio/callback",
  approvals: "/composio/approvals",
  chats: "/composio/chats",
  mcp: "/composio/mcp",
} as const;

export const composioConnectionPath = (connectionId: string): string =>
  `${COMPOSIO_PATHS.connections}/${encodeURIComponent(connectionId)}`;

export const composioChatPolicyPath = (chatSessionId: string): string =>
  `${COMPOSIO_PATHS.chats}/${encodeURIComponent(chatSessionId)}/policy`;

export const composioApprovalResolvePath = (requestId: string): string =>
  `${COMPOSIO_PATHS.approvals}/${encodeURIComponent(requestId)}/resolve`;

/** Background approval cards expire after 30 minutes (matching Grok Bot & Rakazo). */
export const COMPOSIO_BACKGROUND_APPROVAL_TTL_MS = 30 * 60_000;

/** Local bridge waits at most 45 s synchronously (below Codex's 60 s MCP timeout). */
export const COMPOSIO_BRIDGE_SYNC_WAIT_MS = 45_000;

/** Monthly Hobby managed-call cap for silent Sentry threshold alerts (50%, 80%, 95%). */
export const COMPOSIO_HOBBY_MONTHLY_MANAGED_CAP = 20_000;
export const COMPOSIO_CAP_ALERT_THRESHOLDS = [50, 80, 95] as const;

/** Invisible runaway-loop guard: 300 calls in a 5-minute window from one account. */
export const COMPOSIO_BURST_WINDOW_MS = 5 * 60_000;
export const COMPOSIO_BURST_MAX_CALLS = 300;

export type ComposioReadPolicy = "auto" | "off";
export type ComposioActionPolicy = "ask" | "auto" | "off";

export type ComposioTierPolicy = {
  read: ComposioReadPolicy;
  write: ComposioActionPolicy;
  delete: ComposioActionPolicy;
};

export const DEFAULT_COMPOSIO_TIER_POLICY: ComposioTierPolicy = {
  read: "auto",
  write: "ask",
  delete: "ask",
};

/** Parse an untrusted partial tier-policy patch, dropping invalid values. */
export function parseTierPolicyPatch(raw: unknown): Partial<ComposioTierPolicy> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const p = raw as Record<string, unknown>;
  const patch: Partial<ComposioTierPolicy> = {};
  if (p.read === "auto" || p.read === "off") patch.read = p.read;
  if (p.write === "ask" || p.write === "auto" || p.write === "off") patch.write = p.write;
  if (p.delete === "ask" || p.delete === "auto" || p.delete === "off") patch.delete = p.delete;
  return Object.keys(patch).length > 0 ? patch : undefined;
}

export type ComposioConnectInput = {
  toolkitSlug: string;
  appName?: string;
  label?: string;
  where?: ComposioWhereScope;
  projects?: ComposioProjectsScope;
  permissions?: Partial<ComposioTierPolicy>;
};

export type ComposioConnectionPatch = {
  label?: string;
  where?: ComposioWhereScope;
  projects?: ComposioProjectsScope;
  permissions?: Partial<ComposioTierPolicy>;
  allowedActions?: string[];
};

export type ComposioToolTier = "read" | "write" | "delete";

export type ComposioConnectionStatus =
  | "initializing"
  | "active"
  | "expired"
  | "error"
  | "revoked";

export type ComposioConnectionRecord = {
  /** Stable connection id (`ca_...` from Composio). */
  id: string;
  toolkitSlug: string;
  /** User-facing label, e.g. "Work" or "Personal" or email/handle. */
  label: string;
  /** Optional account email/username hint returned by Composio. */
  accountHint: string | null;
  /** The id the app search gives agents ("gmail_red-castle"); null until read, "" when there is none. */
  wordId?: string | null;
  status: ComposioConnectionStatus;
  where: ComposioWhereScope;
  projects: ComposioProjectsScope;
  permissions: ComposioTierPolicy;
  /** Exact tool slugs approved via "Always allow this action". */
  allowedActions: string[];
  /** Marker so bots / Apps tabs can distinguish tiered connections from vendor MCPs. */
  permissionMode: "tiered";
  createdAt: number;
  updatedAt: number;
};

export type ComposioChatPolicyOverride = {
  /** Opaque policy subject key: stable bot subjectId when set, else chatSessionId. */
  chatSessionId: string;
  /** Alias for `chatSessionId` when keyed by a stable cross-machine bot subject id. */
  subjectId?: string;
  /** Specific connection ids switched off for this chat/bot. */
  disabledConnections: string[];
  /** Whole toolkit slugs switched off for this chat/bot. */
  disabledToolkits: string[];
  /** Stricter-only per-connection tier overrides. */
  tierOverrides: Record<string, Partial<ComposioTierPolicy>>;
  updatedAt: number;
};

export type ComposioApprovalTrigger = "person" | "routine" | "webhook" | "bot";

export type ComposioApprovalStatus = "pending" | "approved" | "denied" | "expired";

export type ComposioApprovalDecision = "allow_once" | "always_allow_action" | "deny";

export type ComposioApprovalField = {
  label: string;
  value: string;
};

export type ComposioApprovalActionItem = {
  connectionId: string | null;
  toolkitSlug: string;
  accountLabel: string;
  toolSlug: string;
  actionTitle: string;
  tier: ComposioToolTier;
  /** Clean key fields (To / Subject / Message, Channel / Message, etc.). */
  fields: ComposioApprovalField[];
};

export type ComposioApprovalRecord = {
  requestId: string;
  chatSessionId: string;
  /** Optional stable opaque subject id (e.g. bot id that survives moving machines). */
  subjectId: string | null;
  machineKey: string | null;
  askedBy: string | null;
  trigger: ComposioApprovalTrigger;
  actions: ComposioApprovalActionItem[];
  status: ComposioApprovalStatus;
  decisionMode: "once" | "always_action" | null;
  expiresAt: number | null;
  createdAt: number;
  resolvedAt: number | null;
};

export type ComposioCatalogEntry = {
  slug: string;
  name: string;
  description: string;
  logo: string | null;
  toolsCount: number;
  rateTier: ComposioRateTier;
};

export type ComposioRateTier = "tier_001" | "tier_0002" | "tier_00005" | "tier_00003";

/** Cost in millionths of a dollar per call (Pro overage schedule, verified 2026-12-02). */
export const COMPOSIO_RATE_MICROS: Record<ComposioRateTier, number> = {
  tier_001: 10_000,   // $0.01
  tier_0002: 2_000,   // $0.002
  tier_00005: 500,    // $0.0005
  tier_00003: 300,    // $0.0003
};

/** One-time fee in micros per managed connected account past 1,000 ($0.10). */
export const COMPOSIO_MANAGED_CONNECTION_MICROS = 100_000;

const TIER_001_SLUGS = new Set([
  "salesforce",
  "youtube",
  "reddit",
  "googleads",
  "google_ads",
  "quickbooks",
  "linkedin",
  "zoho_books",
  "gong",
  "zoho_inventory",
  "googlephotos",
  "zoho_invoice",
  "moneybird",
  "blackbaud",
]);

const TIER_0002_SLUGS = new Set([
  "gmail",
  "googlecalendar",
  "googlesuper",
  "microsoft_teams",
  "googledrive",
  "hubspot",
  "slack",
  "googlesheets",
  "jira",
  "trello",
  "discordbot",
  "tiktok_ads",
  "confluence",
  "stack_exchange",
]);

export function composioRateTierForSlug(slug: string): ComposioRateTier {
  const normalized = slug.trim().toLowerCase();
  if (TIER_001_SLUGS.has(normalized)) return "tier_001";
  if (TIER_0002_SLUGS.has(normalized)) return "tier_0002";
  return "tier_00005";
}

/**
 * Toolkits excluded from DAEX's Composio catalogue because DAEX already has a
 * native integration or an official public vendor MCP server (including Trello).
 */
export const COMPOSIO_EXCLUDED_TOOLKITS = new Set([
  // Built into DAEX
  "github",
  "linear",
  "jira",
  "confluence",
  // Official vendor MCP servers in DAEX's catalogue (including Trello)
  "trello",
  "notion",
  "supabase",
  "stripe",
  "sentry",
  "airtable",
  "clickup",
  "monday",
  "attio",
  "cal",
  "intercom",
  "miro",
  "contentful",
  "todoist",
  "square",
  "gitlab",
  "hugging_face",
  "prisma",
  "resend",
  "composio",
]);

const READ_VERBS = /^(?:GET|LIST|FETCH|SEARCH|FIND|READ|VIEW|CHECK|LOOKUP|QUERY|RETRIEVE|DESCRIBE|INSPECT|COUNT|WHOAMI|PROFILE|EXPORT|DOWNLOAD)_/;
const DELETE_VERBS = /(?:^|_)(?:DELETE|REMOVE|TRASH|PURGE|DESTROY|ARCHIVE|REVOKE|UNSUBSCRIBE|TERMINATE|CANCEL|DROP|WIPE|DISCONNECT|ERASE)(?:_|$)/;
const WRITE_VERBS = /(?:^|_)(?:SEND|POST|CREATE|UPDATE|PATCH|PUT|EDIT|MODIFY|WRITE|PUBLISH|REPLY|COMMENT|DRAFT|ADD|INSERT|APPEND|SET|ASSIGN|INVITE|SHARE|UPLOAD|MOVE|COPY|CLONE|DUPLICATE|SCHEDULE|START|STOP|ENABLE|DISABLE|MARK|STAR|PIN|REACT|APPROVE|REJECT|SUBMIT|CHARGE|REFUND)(?:_|$)/;

/**
 * Classify a Composio tool into Read / Write / Delete using the stricter-wins rule:
 * - Official Composio safety tags (`readOnlyHint`, `destructiveHint`) are checked first.
 * - Verb heuristics run alongside them; whenever tag and verb disagree, the
 *   stricter tier wins (`delete > write > read`), so an untagged app (like WhatsApp)
 *   or a mislabeled read tool never slips past approval.
 */
export function classifyComposioToolTier(toolSlug: string, tags?: readonly string[] | null): ComposioToolTier {
  const upper = toolSlug.trim().toUpperCase();
  const normalizedTags = new Set((tags ?? []).map((tag) => tag.trim().toLowerCase()));

  // Strip the leading toolkit prefix (`GMAIL_SEND_EMAIL` -> `SEND_EMAIL`)
  const firstUnderscore = upper.indexOf("_");
  const actionPart = firstUnderscore > 0 ? upper.slice(firstUnderscore + 1) : upper;

  const tagIsDestructive = normalizedTags.has("destructivehint") || normalizedTags.has("destructive");
  const tagIsReadOnly = normalizedTags.has("readonlyhint");
  const tagIsUpdate = normalizedTags.has("updatehint");

  const verbIsDelete = DELETE_VERBS.test(actionPart);
  const verbIsWrite = WRITE_VERBS.test(actionPart);
  const verbIsRead = READ_VERBS.test(actionPart);

  // Strictest first: delete wins over everything.
  if (tagIsDestructive || verbIsDelete) return "delete";

  // Write wins over read when they disagree (stricter wins).
  if (tagIsUpdate || verbIsWrite) return "write";

  // Explicit read tag or clean read verb with no write/delete conflict.
  if (tagIsReadOnly || verbIsRead) return "read";

  // Unknown / unlabeled action defaults safely to write.
  return "write";
}

const POLICY_STRICTNESS: Record<ComposioActionPolicy, number> = {
  auto: 0,
  ask: 1,
  off: 2,
};

/** Merge an account's tier policy with a per-chat/bot override (stricter always wins). */
export function effectiveTierPolicy(
  base: ComposioTierPolicy,
  override?: Partial<ComposioTierPolicy> | null,
): ComposioTierPolicy {
  if (!override) return base;
  const read: ComposioReadPolicy = base.read === "off" || override.read === "off" ? "off" : "auto";
  const stricter = (a: ComposioActionPolicy, b?: ComposioActionPolicy): ComposioActionPolicy =>
    b && POLICY_STRICTNESS[b] > POLICY_STRICTNESS[a] ? b : a;
  return {
    read,
    write: stricter(base.write, override.write),
    delete: stricter(base.delete, override.delete),
  };
}

/** Human-readable action name from a Composio tool slug (`GMAIL_SEND_EMAIL` -> `Send email`). */
export function humanizeComposioToolSlug(toolSlug: string, toolkitSlug?: string): string {
  const upper = toolSlug.trim().toUpperCase();
  const prefix = toolkitSlug ? `${toolkitSlug.trim().toUpperCase().replace(/[^A-Z0-9]/g, "")}_` : "";
  let rest = upper;
  if (prefix && rest.startsWith(prefix)) {
    rest = rest.slice(prefix.length);
  } else {
    const idx = rest.indexOf("_");
    if (idx > 0) rest = rest.slice(idx + 1);
  }
  const [first, ...tail] = rest.split("_").filter(Boolean).map((w) => w.toLowerCase());
  if (!first) return toolSlug;
  return [first.charAt(0).toUpperCase() + first.slice(1), ...tail].join(" ");
}

/** Extract clean, human-friendly preview fields from a tool call's arguments. */
export function formatComposioActionFields(
  args: Record<string, unknown> | null | undefined,
): ComposioApprovalField[] {
  if (!args || typeof args !== "object") return [];
  const preferredOrder = [
    ["to", "To"],
    ["recipient_email", "To"],
    ["recipient", "To"],
    ["channel", "Channel"],
    ["channel_id", "Channel"],
    ["subject", "Subject"],
    ["title", "Title"],
    ["summary", "Title"],
    ["body", "Message"],
    ["text", "Message"],
    ["message", "Message"],
    ["content", "Content"],
    ["caption", "Caption"],
    ["commentary", "Post"],
    ["description", "Description"],
    ["start_datetime", "Starts"],
    ["end_datetime", "Ends"],
  ] as const;

  const fields: ComposioApprovalField[] = [];
  const usedKeys = new Set<string>();
  const stringify = (value: unknown): string | null => {
    if (value == null) return null;
    if (typeof value === "string") {
      const trimmed = value.trim();
      if (!trimmed) return null;
      return trimmed.length > 360 ? `${trimmed.slice(0, 359)}…` : trimmed;
    }
    if (typeof value === "number" || typeof value === "boolean") return String(value);
    if (Array.isArray(value)) {
      const joined = value.map((item) => (typeof item === "string" || typeof item === "number" ? String(item) : JSON.stringify(item))).join(", ");
      return joined.length > 240 ? `${joined.slice(0, 239)}…` : joined || null;
    }
    const serialized = JSON.stringify(value);
    return serialized.length > 240 ? `${serialized.slice(0, 239)}…` : serialized;
  };

  for (const [key, label] of preferredOrder) {
    if (!(key in args)) continue;
    const text = stringify(args[key]);
    if (text) {
      fields.push({ label, value: text });
      usedKeys.add(key);
    }
    if (fields.length >= 5) return fields;
  }

  for (const [key, raw] of Object.entries(args)) {
    if (usedKeys.has(key) || key === "account" || key === "connected_account_id") continue;
    const text = stringify(raw);
    if (!text) continue;
    const label = key.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());
    fields.push({ label, value: text });
    if (fields.length >= 5) break;
  }
  return fields;
}

export type ComposioDailySpendRow = {
  day: string;
  calls: number;
  newConnections: number;
  costMicros: number;
  byTier: Record<ComposioRateTier, { calls: number; costMicros: number }>;
};
