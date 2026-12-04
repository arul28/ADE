# Connected Apps (Composio), Vendor Connectors, and Mac Native Apps

**Settings › Integrations** is the unified account-wide **Connect apps** hub
across desktop, hosted web, and iPhone (with no top-level machine switcher). A
person connects third-party accounts once on their DAEX account (via Composio
Platform managed OAuth), connects multi-account direct vendor MCP servers
(including Sentry, Supabase, Stripe, Notion, and Trello), manages built-in
GitHub, Linear, and Jira integrations, and — whenever the account has at least
one Mac — manages the seven **Mac apps** per Mac.

## Source file map

- Account server (`apps/account-directory/`):
  - `migrations/0094_composio_connections.sql`,
    `migrations/0100_composio_project_scope.sql`: D1 tables for
    `composio_connections` (including `projects_mode`, `projects_json`,
    `personal_chats`), `composio_chat_policies`, `composio_approvals`,
    `composio_sessions`, `composio_usage_days`, and `composio_burst_events`.
  - `src/whereScope.ts`: neutral `WhereScope` (`everywhere`, `only`, `except`),
    `ProjectsScope` (`all`, `only`, `except`, plus `personalChats`),
    `DAEX_CLOUD_WHERE_KEY` (`__ade_cloud__`), `whereAllowsMachine` (with
    `keptSeparate` support), and `projectsAllowsProject` (matching canonical
    `repo:<host>/<owner>/<repo>` keys and rename aliases).
  - `src/composio/contract.ts`: shared types, curated catalog, stricter-wins
    tier classification (`classifyComposioToolTier`), stricter-only policy
    merging (`effectiveTierPolicy`), and card field formatting.
  - `src/composio/client.ts`: Composio v3 API client (`COMPOSIO_API_KEY` stays
    strictly on the Worker), paginated connected-account listing, and upstream
    token revocation on disconnect.
  - `src/composio/store.ts`: D1 CRUD, partial-unique pending approval dedup,
    single-use `once` consumption, daily spend rollups, Sentry cap alerts, and
    account erasure (`deleteComposioAccount`).
  - `src/composio/pages.ts`: public OAuth completion callback page with exact
    trusted-origin redirect validation (`safeComposioReturnUrl`).
  - `src/composio/routes.ts`: `/composio/*` HTTP routes (accepting initial
    `where`, `projects`, and `permissions` during connect) and fail-closed
    `/composio/mcp` gateway (enforcing `X-ADE-Machine-Key`, `X-ADE-Project-Key`,
    and `X-ADE-Is-Personal-Chat`).
- Desktop shared & preload (`apps/desktop/src/`):
  - `shared/whereScope.ts`, `shared/composioConnections.ts`,
    `shared/composioAccountClient.ts`, `shared/types/macAppsIntegration.ts`,
    `shared/machineScope.ts` (`mac_apps` machine route).
  - `shared/mcpCatalogue.ts`, `shared/mcpCatalogueEntries.ts`: vendor connector
    catalog with per-project default scope hints (`defaultProjectScopeForMcpCatalogue`).
  - `shared/settingsManifest.ts`: `"integrations"` is in `ACCOUNT_ONLY_TAB_IDS`
    (never shows `ProjectCopyBar`), `integrations.apps` (`web: "account"`).
  - `shared/adeActionAccess.ts`, `shared/ipc.ts`, `preload/preload.ts`,
    `preload/global.d.ts`.
- Desktop main, brain & CLI:
  - `main/services/composio/composioAppsCache.ts`: secret-free machine-local
    `<adeHome>/composio-active.json` cache (stores scoped connection entries so
    the `daex-apps` bridge only attaches when at least one active account
    matches the chat's computer and project).
  - `main/services/composio/composioAppsDomain.ts`: brain domain
    `composio_apps` with the 45-second bounded approval wait and delayed
    wake-on-approve.
  - `main/services/macApps/macAppsService.ts`, `macAppsDomain.ts`: all seven
    macOS native apps (Messages, Contacts, Notes, Reminders, Calendar, Mail,
    Location), reachable remotely through each Mac's `mac_apps` machine route.
  - `main/services/chat/mcpRegistryLaunch.ts`,
    `main/services/mcp/trackedCliUserMcp.ts`,
    `main/services/chat/agentChatService.ts`: injects the secret-free
    `daex-apps` stdio MCP bridge (`daex apps mcp`) across all 13 providers and
    personal chats whenever active connections match the launch's computer and
    project scope, forwarding `ADE_PROJECT_REPO_KEYS` and `ADE_IS_PERSONAL_CHAT`.
  - `apps/ade-cli/src/cliApps.ts`: `daex apps` and `daex contacts|notes|reminders|calendar|mail|location`.
- UI clients:
  - Desktop & hosted web:
    `renderer/components/settings/integrations/{IntegrationsHome,ComposioAppPage,VendorMcpAppPage,MacAppDetailPage,UnifiedBuiltInPages,WhereScopePicker,ProjectScopePicker,ScopePickerShared,TierControls,integrationAppShared}.tsx`,
    `renderer/components/settings/integrations/{integrationRows,useComposioConnections,useAllMacApps,useIntegrationScopes}.ts`,
    `connectApps.css`, `renderer/components/settings/machines/{MachineOnThisComputer.tsx,connectedAppsModel.ts}`
    ("Connected apps" tile), `renderer/components/chat/ConnectionApprovalCard.tsx`,
    `renderer/webclient/adapter/index.ts`.
  - App icons (desktop & hosted web):
    `renderer/components/settings/integrations/appIcons.tsx` and `appIcons.css`,
    with the artwork in `renderer/assets/app-icons/` (72 bundled WebP and SVG
    icons). `main/rendererCsp.ts` and `renderer/webclient/public/_headers`
    allow the one remote logo host.
  - iPhone: `apps/ios/ADE/Views/Settings/SettingsIntegrationsPage.swift`,
    `apps/ios/ADE/Views/Work/WorkSettingsCatalog.swift`,
    `apps/ios/ADE/Views/Components/ADEKitSettings.swift` (`ADEBrand.connectedApp`),
    with the artwork in `apps/ios/ADE/Assets.xcassets/ComposioLogo_*.imageset`
    (65 PNG assets).

## How connected apps work

- **Multi-account, Computers, and Projects scoping.** Both Composio apps and
  direct vendor MCP connectors support multiple accounts per app (for example
  Work and Personal) with editable labels. Each account carries two orthogonal
  scopes, shown and editable right before connecting as well as afterward:
  - **Computers (`WhereScope`):** `All computers`, `Only…`, or `All but…`, with
    **DAEX Cloud** listed as one computer (`__ade_cloud__`). A computer with
    "Keep this computer separate" enabled (`keptSeparate: true`) receives an
    account only when explicitly named in `Only…`, and new connections made from
    that computer default to `Only <this computer>`.
  - **Projects (`ProjectsScope`):** `All projects`, `Only…`, or `All but…`,
    stored by canonical repository identity (`repo:<host>/<owner>/<repo>`) so
    renamed repos keep working, plus a **Personal chats & Scouts** toggle.
    Clearly project-bound tools (such as Asana, Basecamp, Wrike, Productboard,
    PagerDuty, Bitbucket, Sentry, Supabase, Stripe, PostHog, Cloudflare, Neon,
    Vercel, Datadog, ClickUp, monday.com, Trello) default to `Only <open project>`
    when a project is open; general tools default to `All projects`.
- **Per-computer audit under Machines.** Settings › Your computers › `<Computer>`
  includes a read-only **Connected apps** tile showing every active Composio
  account and vendor/custom connector whose `Where` scope includes that computer
  (computed purely from account data without waking a cloud computer), plus its
  connected Mac apps if it is a Mac. Each row links directly to the app's page.
- **Built-in GitHub, Linear, and Jira without a top switcher.** GitHub shows an
  "On each computer" status list when the account has two or more computers,
  while Linear and Jira show the active project context ("Connected for
  `<Project>` · synced across your computers and DAEX Cloud").
- **App icons.** Every row draws its app's own artwork from the bundle first, so
  an icon shows offline and needs no request; only an app from the live
  catalogue falls back to `https://logos.composio.dev`.
- **Computers & Projects on the phone.** The phone sets `All computers` or
  `Only DAEX Cloud`. Scopes naming specific computers or projects stay
  read-only there with the hint "Set on your computer", so the phone never
  overwrites the desktop's lists.
- **3-tier permissions (Read / Write & send / Delete).** Enforced on the account
  server at `/composio/mcp` before any call reaches Composio, so all 13 agent
  providers get the same gate. Defaults are **Read: Run automatically**,
  **Write & send: Ask first**, **Delete: Ask first**. Classification combines
  Composio tool metadata tags with slug verbs, taking the stricter tier
  (unknown tools default to `write`).
- **Per-chat / per-bot overrides.** All chats and bots share connected accounts
  by default; any chat or bot (addressed by an opaque `subjectId`, falling back
  to `chatSessionId`) can disable specific accounts or toolkits or tighten a
  tier (`auto → ask → off`), never loosen it. A stricter per-chat `ask` rule
  overrides a connection's saved `Always allow this action` list.
- **Approvals and 45-second wait.** When a call needs approval, `/composio/mcp`
  returns HTTP `202` with a durable approval record. The brain shows one
  user-only card (`ConnectionApprovalCard`) in chat and waits up to 45 seconds
  (below Codex's 60-second MCP timeout). Quick clicks re-run the tool call in
  the same turn; slower clicks leave the card open and wake the chat on
  approval. Live chats stay open without a timer; background runs (`routine`,
  `webhook`, `bot`) expire after 30 minutes.
- **Security boundary.** On a local machine running an agent in full-access
  mode, the agent still has shell and network access outside DAEX's bridge. The
  bridge protects the OAuth tokens held by DAEX/Composio (which never leave the
  account server) and enforces the 3-tier Read / Write / Delete gate uniformly
  across all 13 providers and on DAEX Cloud. Vendor MCP servers added directly
  follow the chat's permission mode rather than DAEX's 3-tier bridge.
- **Silent usage tracking.** `/composio/mcp` records daily calls and new
  connections in `composio_usage_days` and sends silent Sentry threshold alerts
  at 50%, 80%, and 95% of the monthly managed-call cap. Account erasure deletes
  all connections, policies, approvals, sessions, and daily usage rows.

## Mac native apps

Whenever the account has at least one Mac (even when viewing from Windows,
Linux, or hosted web), Settings › Integrations includes a **Mac apps** category
listing seven native apps: **Messages**, **Contacts**, **Notes**,
**Reminders**, **Calendar**, **Mail**, and **Location**. Opening any Mac app
shows one card per paired Mac (this Mac first, then online Macs, then offline
Macs), naming each Mac explicitly and routing reads and edits over that Mac's
`mac_apps` machine route. Each app has its own Read / Write / Delete policy and
uses the same user-only approval card (`mac_apps` domain). On accounts with no
Macs, the **Mac apps** category is hidden.
