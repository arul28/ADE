-- Composio Platform connections, per-machine Where scoping, 3-tier Read/Write/Delete
-- policies, per-chat/bot stricter-only overrides, durable approvals, cached sessions,
-- daily spend rollups, and catalog/tool-tier caches.

CREATE TABLE IF NOT EXISTS composio_connections (
  user_id TEXT NOT NULL,
  connection_id TEXT NOT NULL,
  toolkit_slug TEXT NOT NULL,
  label TEXT NOT NULL DEFAULT '',
  account_hint TEXT,
  status TEXT NOT NULL DEFAULT 'initializing',
  where_mode TEXT NOT NULL DEFAULT 'everywhere',
  where_machines_json TEXT NOT NULL DEFAULT '[]',
  read_policy TEXT NOT NULL DEFAULT 'auto',
  write_policy TEXT NOT NULL DEFAULT 'ask',
  delete_policy TEXT NOT NULL DEFAULT 'ask',
  allowed_actions_json TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, connection_id)
);

CREATE INDEX IF NOT EXISTS idx_composio_connections_user_toolkit
  ON composio_connections (user_id, toolkit_slug);

CREATE TABLE IF NOT EXISTS composio_chat_overrides (
  user_id TEXT NOT NULL,
  chat_session_id TEXT NOT NULL,
  disabled_connections_json TEXT NOT NULL DEFAULT '[]',
  disabled_toolkits_json TEXT NOT NULL DEFAULT '[]',
  tier_overrides_json TEXT NOT NULL DEFAULT '{}',
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, chat_session_id)
);

CREATE TABLE IF NOT EXISTS composio_sessions (
  user_id TEXT NOT NULL,
  scope_hash TEXT NOT NULL,
  session_id TEXT NOT NULL,
  mcp_url TEXT NOT NULL,
  toolkits_json TEXT NOT NULL,
  read_only INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, scope_hash)
);

CREATE INDEX IF NOT EXISTS idx_composio_sessions_last_used
  ON composio_sessions (last_used_at);

CREATE TABLE IF NOT EXISTS composio_approvals (
  request_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  chat_session_id TEXT NOT NULL,
  subject_id TEXT,
  machine_key TEXT,
  dedup_key TEXT NOT NULL,
  asked_by TEXT,
  trigger_kind TEXT NOT NULL DEFAULT 'person',
  actions_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  decision_mode TEXT,
  consumed_at INTEGER,
  expires_at INTEGER,
  created_at INTEGER NOT NULL,
  resolved_at INTEGER
);

CREATE INDEX IF NOT EXISTS idx_composio_approvals_user_status
  ON composio_approvals (user_id, status, created_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS idx_composio_approvals_pending_dedup
  ON composio_approvals (user_id, dedup_key)
  WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS idx_composio_approvals_dedup
  ON composio_approvals (user_id, dedup_key, status);

CREATE INDEX IF NOT EXISTS idx_composio_approvals_chat
  ON composio_approvals (user_id, chat_session_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_composio_approvals_expires
  ON composio_approvals (status, expires_at)
  WHERE status = 'pending' AND expires_at IS NOT NULL;

CREATE TABLE IF NOT EXISTS composio_usage_days (
  day TEXT NOT NULL,
  user_id TEXT NOT NULL,
  toolkit_slug TEXT NOT NULL,
  rate_tier TEXT NOT NULL,
  calls INTEGER NOT NULL DEFAULT 0,
  new_connections INTEGER NOT NULL DEFAULT 0,
  cost_micros INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, user_id, toolkit_slug, rate_tier)
);

CREATE INDEX IF NOT EXISTS idx_composio_usage_days_day
  ON composio_usage_days (day);

CREATE TABLE IF NOT EXISTS composio_catalog_cache (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  items_json TEXT NOT NULL,
  fetched_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS composio_tool_tier_cache (
  tool_slug TEXT PRIMARY KEY,
  toolkit_slug TEXT NOT NULL,
  tags_json TEXT NOT NULL DEFAULT '[]',
  tier TEXT NOT NULL,
  fetched_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS composio_cap_alerts (
  month TEXT NOT NULL,
  threshold_pct INTEGER NOT NULL,
  alerted_at INTEGER NOT NULL,
  PRIMARY KEY (month, threshold_pct)
);

CREATE TABLE IF NOT EXISTS composio_burst_windows (
  user_id TEXT NOT NULL,
  window_start INTEGER NOT NULL,
  calls INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, window_start)
);
