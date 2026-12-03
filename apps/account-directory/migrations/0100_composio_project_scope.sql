-- Per-project availability scoping for Composio connections (aligned with
-- Computers/Where scoping: all / only / except + personal chats toggle).

ALTER TABLE composio_connections
  ADD COLUMN projects_mode TEXT NOT NULL DEFAULT 'all';

ALTER TABLE composio_connections
  ADD COLUMN projects_json TEXT NOT NULL DEFAULT '[]';

ALTER TABLE composio_connections
  ADD COLUMN personal_chats INTEGER NOT NULL DEFAULT 1;
