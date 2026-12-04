/**
 * Shared contract and curated plug-and-play catalogue for Composio Platform
 * app connections across desktop, CLI brain, hosted web, and iOS.
 *
 * Every curated entry below was verified live against Composio's Platform API
 * as a one-click Composio-managed OAuth app with zero overlap against DAEX's
 * built-in integrations (GitHub, Linear, Jira) or official vendor MCP servers
 * (Notion, Stripe, Sentry, Supabase, Trello, etc.).
 */

import type { PendingInputRequest } from "./types/chat";

export {
  COMPOSIO_BACKGROUND_APPROVAL_TTL_MS,
  COMPOSIO_BRIDGE_SYNC_WAIT_MS,
  COMPOSIO_EXCLUDED_TOOLKITS,
  COMPOSIO_PATHS,
  DAEX_CLOUD_WHERE_KEY,
  DEFAULT_COMPOSIO_TIER_POLICY,
  DEFAULT_PROJECTS_SCOPE,
  DEFAULT_WHERE_SCOPE,
  classifyComposioToolTier,
  composioApprovalResolvePath,
  composioChatPolicyPath,
  composioConnectionPath,
  composioRateTierForSlug,
  effectiveTierPolicy,
  formatComposioActionFields,
  humanizeComposioToolSlug,
  normalizeProjectsScope,
  normalizeWhereScope,
  parseTierPolicyPatch,
  projectsAllowsProject,
  projectsScopeAllowsPersonalChats,
  whereAllowsMachine,
  type ComposioActionPolicy,
  type ComposioApprovalActionItem,
  type ComposioApprovalDecision,
  type ComposioApprovalField,
  type ComposioApprovalRecord,
  type ComposioApprovalStatus,
  type ComposioApprovalTrigger,
  type ComposioCatalogEntry,
  type ComposioChatPolicyOverride,
  type ComposioConnectInput,
  type ComposioConnectionPatch,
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
  type ProjectsScope,
  type ProjectsScopeMode,
} from "../../../account-directory/src/composio/contract";
import type { DefaultAppProjectScope } from "./whereScope";

import type {
  ComposioApprovalActionItem,
  ComposioApprovalTrigger,
  ComposioConnectionRecord,
} from "../../../account-directory/src/composio/contract";

/**
 * `providerMetadata` key on the shared user-only approval card for Composio
 * and Mac native Write / Delete tool actions. Its presence makes the card
 * user-only (`isUserOnlyConsentCard`): no agent or parent chat can answer it.
 */
export const CONNECTION_APPROVAL_METADATA_KEY = "connectionActionApproval" as const;

/**
 * `providerMetadata` key on the in-chat card asking the person to connect a
 * Composio app (`daex apps connect <slug>`). Also user-only.
 */
export const COMPOSIO_CONNECT_METADATA_KEY = "composioConnectRequest" as const;

export const CONNECTION_APPROVAL_QUESTION_ID = "connection_action_approval" as const;

export type ConnectionApprovalCardMetadata = {
  requestId: string;
  source: "composio" | "mac_app";
  askedBy: string | null;
  trigger: ComposioApprovalTrigger;
  expiresAt: number | null;
  actions: ComposioApprovalActionItem[];
};

export type ComposioConnectCardMetadata = {
  toolkitSlug: string;
  appName: string;
  reason: string;
  redirectUrl: string | null;
  connectionId: string | null;
};

/**
 * Unified connection item shared by Integrations home, web, iOS, and Bots Apps
 * panels. Every item has a stable `id`, display `label`, and `permissionMode`
 * so any surface can show tiered apps (Composio / Mac) beside vendor servers
 * ("Follows chat access level") in one list.
 */
export type UnifiedConnectionItem = {
  id: string;
  kind: "builtin" | "mac_app" | "composio" | "vendor_mcp";
  slug: string;
  appName: string;
  accountLabel: string | null;
  connected: boolean;
  /** `"tiered"` = Read/Write/Delete card rules; `"chat_access"` = follows the chat/bot's own permission mode. */
  permissionMode: "tiered" | "chat_access";
  /** True when the connection can only be managed on a desktop computer (local stdio MCP). */
  desktopOnly?: boolean;
  composio?: ComposioConnectionRecord;
};

export type ComposioCuratedCategory =
  | "google"
  | "microsoft"
  | "communication"
  | "social"
  | "productivity"
  | "design"
  | "crm"
  | "finance"
  | "dev";

export type ComposioCuratedApp = {
  slug: string;
  name: string;
  description: string;
  category: ComposioCuratedCategory;
  accent: string;
  /** Show in the unified Popular tab alongside top vendor connections. */
  popular?: boolean;
  /** Optional short hint shown on the detail screen (e.g. Meta Business account note). */
  note?: string;
  /** Default project scope when connecting with a project open (`current_project` for project-bound trackers/ops tools). */
  defaultScope?: DefaultAppProjectScope;
};

export const COMPOSIO_CURATED_APPS: readonly ComposioCuratedApp[] = [
  // Google Workspace
  { slug: "gmail", name: "Gmail", description: "Read, search, draft, and send emails.", category: "google", accent: "#EA4335", popular: true },
  { slug: "googlecalendar", name: "Google Calendar", description: "Check your schedule and create events.", category: "google", accent: "#4285F4", popular: true },
  { slug: "googledrive", name: "Google Drive", description: "Search, organize, and share files.", category: "google", accent: "#0F9D58", popular: true },
  { slug: "googledocs", name: "Google Docs", description: "Read, create, and edit documents.", category: "google", accent: "#4285F4" },
  { slug: "googlesheets", name: "Google Sheets", description: "Read and update spreadsheets.", category: "google", accent: "#0F9D58" },
  { slug: "googleslides", name: "Google Slides", description: "Read and build slide decks.", category: "google", accent: "#F4B400" },
  { slug: "googlemeet", name: "Google Meet", description: "Create and manage video meetings.", category: "google", accent: "#00897B" },
  { slug: "googletasks", name: "Google Tasks", description: "View and manage your task lists.", category: "google", accent: "#4285F4" },
  { slug: "googlephotos", name: "Google Photos", description: "Search and manage photos and albums.", category: "google", accent: "#EA4335" },
  { slug: "google_analytics", name: "Google Analytics", description: "Query traffic and conversion reports.", category: "google", accent: "#E37400", defaultScope: "current_project" },
  { slug: "google_search_console", name: "Search Console", description: "Check search rankings and indexing.", category: "google", accent: "#4285F4", defaultScope: "current_project" },
  { slug: "google_maps", name: "Google Maps", description: "Look up places, routes, and directions.", category: "google", accent: "#34A853" },
  { slug: "notebook_lm", name: "NotebookLM", description: "Work with notebooks and sources.", category: "google", accent: "#4285F4" },

  // Microsoft 365
  { slug: "outlook", name: "Outlook", description: "Read and send mail, check your calendar.", category: "microsoft", accent: "#0078D4", popular: true },
  { slug: "microsoft_teams", name: "Microsoft Teams", description: "Read channels, reply, and set meetings.", category: "microsoft", accent: "#6264A7", popular: true },
  { slug: "one_drive", name: "OneDrive", description: "Browse, read, and upload cloud files.", category: "microsoft", accent: "#0364B8" },
  { slug: "share_point", name: "SharePoint", description: "Search team sites and documents.", category: "microsoft", accent: "#038387" },
  { slug: "excel", name: "Microsoft Excel", description: "Read and update Excel workbooks.", category: "microsoft", accent: "#217346" },
  { slug: "microsoft_word", name: "Microsoft Word", description: "Read and create Word documents.", category: "microsoft", accent: "#2B579A" },
  { slug: "microsoft_powerpoint", name: "PowerPoint", description: "Read and edit PowerPoint decks.", category: "microsoft", accent: "#D24726" },
  { slug: "onenote", name: "OneNote", description: "Search and create notes.", category: "microsoft", accent: "#7719AA" },
  { slug: "microsoft_todo", name: "Microsoft To Do", description: "Check and manage your To Do tasks.", category: "microsoft", accent: "#2564CF" },

  // Communication & Meetings
  { slug: "slack", name: "Slack", description: "Search channels and post messages.", category: "communication", accent: "#4A154B", popular: true },
  { slug: "discord", name: "Discord", description: "Read channels and send messages.", category: "communication", accent: "#5865F2", popular: true },
  { slug: "zoom", name: "Zoom", description: "Schedule meetings and find recordings.", category: "communication", accent: "#2D8CFF", popular: true },
  { slug: "whatsapp", name: "WhatsApp", description: "Send WhatsApp Business messages.", category: "communication", accent: "#25D366", note: "Requires a WhatsApp Business account." },
  { slug: "fathom", name: "Fathom", description: "Pull meeting notes and transcripts.", category: "communication", accent: "#00B4D8" },

  // Social & Creator
  { slug: "instagram", name: "Instagram", description: "Publish posts and reply to comments.", category: "social", accent: "#E1306C", popular: true, note: "Meta's API requires an Instagram Business or Creator account." },
  { slug: "linkedin", name: "LinkedIn", description: "Publish posts and manage your page.", category: "social", accent: "#0A66C2", popular: true },
  { slug: "youtube", name: "YouTube", description: "Browse channels and manage videos.", category: "social", accent: "#FF0000", popular: true },
  { slug: "reddit", name: "Reddit", description: "Read threads and post replies.", category: "social", accent: "#FF4500" },
  { slug: "facebook", name: "Facebook", description: "Manage pages, posts, and comments.", category: "social", accent: "#1877F2" },
  { slug: "pinterest", name: "Pinterest", description: "Create and organize boards and pins.", category: "social", accent: "#E60023" },
  { slug: "twitch", name: "Twitch", description: "Manage streams, clips, and channel info.", category: "social", accent: "#9146FF" },
  { slug: "eventbrite", name: "Eventbrite", description: "Manage events and attendees.", category: "social", accent: "#F05537" },

  // Productivity & Work
  { slug: "asana", name: "Asana", description: "Track projects and tasks.", category: "productivity", accent: "#F06A6A", popular: true, defaultScope: "current_project" },
  { slug: "calendly", name: "Calendly", description: "Check availability and bookings.", category: "productivity", accent: "#006BFF" },
  { slug: "basecamp", name: "Basecamp", description: "Read projects, to-dos, and messages.", category: "productivity", accent: "#1D2D35", defaultScope: "current_project" },
  { slug: "wrike", name: "Wrike", description: "Manage folders, projects, and tasks.", category: "productivity", accent: "#08CF65", defaultScope: "current_project" },
  { slug: "ticktick", name: "TickTick", description: "View and create tasks and reminders.", category: "productivity", accent: "#4772FA" },
  { slug: "typeform", name: "Typeform", description: "Inspect forms and read responses.", category: "productivity", accent: "#262627" },
  { slug: "productboard", name: "Productboard", description: "Review features, notes, and roadmaps.", category: "productivity", accent: "#0065FF", defaultScope: "current_project" },
  { slug: "dub", name: "Dub", description: "Create and track short links.", category: "productivity", accent: "#111111", defaultScope: "current_project" },

  // Files & Design
  { slug: "figma", name: "Figma", description: "Inspect files, comments, and components.", category: "design", accent: "#F24E1E", popular: true },
  { slug: "canva", name: "Canva", description: "Browse designs, folders, and export assets.", category: "design", accent: "#00C4CC" },
  { slug: "dropbox", name: "Dropbox", description: "Search, read, and organize files.", category: "design", accent: "#0061FF" },
  { slug: "box", name: "Box", description: "Browse folders, files, and shared links.", category: "design", accent: "#0061D5" },
  { slug: "zeplin", name: "Zeplin", description: "Inspect design specs and comments.", category: "design", accent: "#FDBD39", defaultScope: "current_project" },

  // CRM, Support & Marketing
  { slug: "hubspot", name: "HubSpot", description: "Manage contacts, deals, and tickets.", category: "crm", accent: "#FF7A59", popular: true },
  { slug: "salesforce", name: "Salesforce", description: "Query leads, accounts, and reports.", category: "crm", accent: "#00A1E0" },
  { slug: "zendesk", name: "Zendesk", description: "Search support tickets and draft replies.", category: "crm", accent: "#03363D" },
  { slug: "mailchimp", name: "Mailchimp", description: "Manage audiences and campaigns.", category: "crm", accent: "#FFE01B" },
  { slug: "kit", name: "Kit", description: "Manage subscribers and broadcasts.", category: "crm", accent: "#FB6970" },
  { slug: "metaads", name: "Meta Ads", description: "Check ad campaigns and spend.", category: "crm", accent: "#0866FF" },
  { slug: "googleads", name: "Google Ads", description: "Query ad campaigns and metrics.", category: "crm", accent: "#4285F4" },
  { slug: "greenhouse", name: "Greenhouse", description: "Review candidates and hiring stages.", category: "crm", accent: "#24A47F" },

  // Finance & Personal
  { slug: "quickbooks", name: "QuickBooks", description: "Check invoices and bookkeeping.", category: "finance", accent: "#2CA01C" },
  { slug: "ynab", name: "YNAB", description: "Check budgets and transactions.", category: "finance", accent: "#85C3E9" },
  { slug: "splitwise", name: "Splitwise", description: "View shared expenses and balances.", category: "finance", accent: "#5BC5A7" },
  { slug: "gumroad", name: "Gumroad", description: "Check products and sales.", category: "finance", accent: "#FF90E8" },
  { slug: "harvest", name: "Harvest", description: "Log time and check invoices.", category: "finance", accent: "#FA5D00" },
  { slug: "wakatime", name: "WakaTime", description: "View coding activity and stats.", category: "finance", accent: "#1F2937" },

  // Dev & Ops (not covered by direct vendor MCPs)
  { slug: "pagerduty", name: "PagerDuty", description: "Check incidents and on-call schedules.", category: "dev", accent: "#06AC38", defaultScope: "current_project" },
  { slug: "bitbucket", name: "Bitbucket", description: "Browse repositories and pull requests.", category: "dev", accent: "#0052CC", defaultScope: "current_project" },
  { slug: "crowdin", name: "Crowdin", description: "Manage translation projects.", category: "dev", accent: "#2E3340", defaultScope: "current_project" },
];

const CURATED_BY_SLUG = new Map(COMPOSIO_CURATED_APPS.map((app) => [app.slug, app]));

export function composioCuratedApp(slug: string | null | undefined): ComposioCuratedApp | null {
  if (!slug) return null;
  return CURATED_BY_SLUG.get(slug.trim().toLowerCase()) ?? null;
}

/** Which account a connection is, in one line: the name the person gave it, then the app's own email or username. */
export function composioAccountLine(connection: { toolkitSlug: string; label: string; accountHint: string | null }): string {
  const appName = composioCuratedApp(connection.toolkitSlug)?.name ?? connection.toolkitSlug;
  const label = connection.label.trim();
  const hint = connection.accountHint?.trim() ?? "";
  const named = label.toLowerCase() !== appName.toLowerCase() && label.toLowerCase() !== hint.toLowerCase();
  return [named ? label : "", hint].filter(Boolean).join(" · ");
}

/** Whether a Composio app should default to the current project when connected inside a project. */
export function defaultProjectScopeForComposioApp(slug: string | null | undefined): DefaultAppProjectScope {
  const app = composioCuratedApp(slug);
  return app?.defaultScope ?? "all_projects";
}

export function composioLogoUrl(slug: string): string {
  return `https://logos.composio.dev/api/${encodeURIComponent(slug.trim().toLowerCase())}`;
}

function readRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

export function readConnectionApprovalCard(
  request: Pick<PendingInputRequest, "providerMetadata"> | null | undefined,
): ConnectionApprovalCardMetadata | null {
  const raw = readRecord(request?.providerMetadata?.[CONNECTION_APPROVAL_METADATA_KEY]);
  if (!raw || typeof raw.requestId !== "string" || !Array.isArray(raw.actions)) return null;
  const trigger: ComposioApprovalTrigger =
    raw.trigger === "routine" || raw.trigger === "webhook" || raw.trigger === "bot"
      ? raw.trigger
      : "person";
  return {
    requestId: raw.requestId,
    source: raw.source === "mac_app" ? "mac_app" : "composio",
    askedBy: typeof raw.askedBy === "string" ? raw.askedBy : null,
    trigger,
    expiresAt: typeof raw.expiresAt === "number" ? raw.expiresAt : null,
    actions: raw.actions as ComposioApprovalActionItem[],
  };
}

export function readComposioConnectCard(
  request: Pick<PendingInputRequest, "providerMetadata"> | null | undefined,
): ComposioConnectCardMetadata | null {
  const raw = readRecord(request?.providerMetadata?.[COMPOSIO_CONNECT_METADATA_KEY]);
  if (!raw || typeof raw.toolkitSlug !== "string") return null;
  return {
    toolkitSlug: raw.toolkitSlug,
    appName: typeof raw.appName === "string" ? raw.appName : raw.toolkitSlug,
    reason: typeof raw.reason === "string" ? raw.reason : "",
    redirectUrl: typeof raw.redirectUrl === "string" ? raw.redirectUrl : null,
    connectionId: typeof raw.connectionId === "string" ? raw.connectionId : null,
  };
}
