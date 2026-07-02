-- 002_provider_refactor: Rename provider_configs, drop api_keys, add api_credentials

-- Rename provider_configs to provider_connections (SQLite doesn't support RENAME COLUMN easily,
-- but it does support RENAME TABLE)
ALTER TABLE provider_configs RENAME TO provider_connections;

-- Drop the old api_keys table (keys are now stored in Vault by credentialId)
DROP TABLE IF EXISTS api_keys;

-- Create new api_credentials table (key values stored in Vault)
CREATE TABLE IF NOT EXISTS api_credentials (
  id TEXT PRIMARY KEY,
  connection_id TEXT NOT NULL REFERENCES provider_connections(id) ON DELETE CASCADE,
  label TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_api_credentials_connection ON api_credentials(connection_id);
