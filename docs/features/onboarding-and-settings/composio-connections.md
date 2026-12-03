# Connected Apps (Composio) and "This Mac" Native Apps

**Settings › Integrations** is the unified **Connect apps** hub across desktop,
hosted web, and iPhone. A person connects third-party accounts once on their
DAEX account (via Composio Platform managed OAuth), adds vendor MCP servers
(including official Trello), and — on macOS — enables the seven **This Mac**
native apps.

## Source file map

- Account server (`apps/account-directory/`):
  - `migrations/0094_composio_connections.sql`: D1 tables for
    `composio_connections`, `composio_chat_policies`, `composio_approvals`,
    `composio_sessions`, `composio_usage_days`, and `composio_burst_events`.
  - `src/whereScope.ts`: neutral `WhereScope` (`everywhere`, `only`, `except`),
    `DAEX_CLOUD_WHERE_KEY` (`__ade_cloud__`), and `whereAllowsMachine` (with
    `keptSeparate` support for the secrets/sign-ins trust model).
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
  - `src/composio/routes.ts`: `/composio/*` HTTP routes and fail-closed
    `/composio/mcp` gateway.
- Desktop shared & preload (`apps/desktop/src/`):
  - `shared/whereScope.ts`, `shared/composioConnections.ts`,
    `shared/composioAccountClient.ts`, `shared/types/macAppsIntegration.ts`.
  - `shared/mcpCatalogueEntries.ts`: adds official Trello vendor MCP.
  - `shared/settingsManifest.ts`: `integrations.apps` (`web: "account"`).
  - `shared/adeActionAccess.ts`, `shared/ipc.ts`, `preload/preload.ts`,
    `preload/global.d.ts`.
- Desktop main, brain & CLI:
  - `main/services/composio/composioAppsCache.ts`: secret-free machine-local
    `<adeHome>/composio-active.json` cache (warmed in the background, cleared on
    sign-out and account delete).
  - `main/services/composio/composioAppsDomain.ts`: brain domain
    `composio_apps` with the 45-second bounded approval wait and delayed
    wake-on-approve.
  - `main/services/macApps/macAppsService.ts`, `macAppsDomain.ts`: all seven
    macOS native apps (Messages, Contacts, Notes, Reminders, Calendar, Mail,
    Location).
  - `main/services/chat/mcpRegistryLaunch.ts`,
    `main/services/mcp/trackedCliUserMcp.ts`,
    `main/services/chat/agentChatService.ts`: injects the secret-free
    `daex-apps` stdio MCP bridge (`daex apps mcp`) across all 13 providers and
    personal chats whenever active connections exist.
  - `apps/ade-cli/src/cliApps.ts`: `daex apps` and `daex contacts|notes|reminders|calendar|mail|location`.
- UI clients:
  - Desktop & hosted web:
    `renderer/components/settings/integrations/{IntegrationsHome,ComposioAppPage,MacAppDetailPage,WhereScopePicker,useComposioConnections,useMacApps}.tsx`,
    `connectApps.css`, `renderer/components/chat/ConnectionApprovalCard.tsx`,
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

- **Multi-account & Where scoping.** Each app supports multiple connected
  accounts (for example Work and Personal) with editable labels. Each account
  has a `Where` scope (`Everywhere`, `Only on…`, or `Everywhere except…`) where
  **DAEX Cloud** is listed as one machine (`__ade_cloud__`). A computer with
  "Keep this computer separate" enabled (`keptSeparate: true`) receives an
  account only when explicitly named in `Only on…`.
- **App icons.** Every row draws its app's own artwork from the bundle first, so
  an icon shows offline and needs no request; only an app from the live
  catalogue falls back to `https://logos.composio.dev`.
- **Where on the phone.** The phone sets `Everywhere` or `DAEX Cloud only`. A
  scope that names single computers stays read-only there, with the hint "Set on
  your computer", so the phone never overwrites the desktop's machine list.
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

## "This Mac" native apps

On macOS desktop, Settings › Integrations lists seven native apps: **Messages**,
**Contacts**, **Notes**, **Reminders**, **Calendar**, **Mail**, and
**Location**. Each app has its own Read / Write / Delete policy and uses the
same user-only approval card (`mac_apps` domain). Messages shares its existing
bridge and Contacts lookup. On Windows, Linux, hosted web, and iPhone, the
"This Mac" section is hidden (not applicable outside macOS).
