import path from 'node:path';
import Database from 'better-sqlite3';
import { dataDir } from './database.js';

const database = new Database(path.join(dataDir, 'tracebill.sqlite'));
database.pragma('journal_mode = WAL');
database.exec(`
  CREATE TABLE IF NOT EXISTS spreadsheet_integrations (
    organization_id TEXT NOT NULL,
    provider TEXT NOT NULL,
    email TEXT,
    encrypted_refresh_token TEXT NOT NULL,
    workbook_id TEXT NOT NULL,
    workbook_url TEXT NOT NULL,
    workbook_metadata TEXT NOT NULL DEFAULT '{}',
    connected_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    last_sync_at TEXT,
    last_error TEXT,
    PRIMARY KEY (organization_id, provider)
  );
  CREATE TABLE IF NOT EXISTS spreadsheet_oauth_states (
    state_hash TEXT PRIMARY KEY,
    organization_id TEXT NOT NULL,
    provider TEXT NOT NULL,
    expires_at INTEGER NOT NULL
  );
`);

export function saveSpreadsheetOAuthState(stateHash, organizationId, provider, expiresAt) {
  database.transaction(() => {
    database.prepare('DELETE FROM spreadsheet_oauth_states WHERE expires_at < ?').run(Date.now());
    database.prepare(`INSERT INTO spreadsheet_oauth_states (state_hash, organization_id, provider, expires_at)
      VALUES (?, ?, ?, ?)`).run(stateHash, organizationId, provider, expiresAt);
  })();
}

export function consumeSpreadsheetOAuthState(stateHash) {
  return database.transaction(() => {
    const state = database.prepare(`SELECT organization_id AS organizationId, provider, expires_at AS expiresAt
      FROM spreadsheet_oauth_states WHERE state_hash = ?`).get(stateHash);
    database.prepare('DELETE FROM spreadsheet_oauth_states WHERE state_hash = ?').run(stateHash);
    if (!state || state.expiresAt < Date.now()) return null;
    return { organizationId: state.organizationId, provider: state.provider };
  })();
}

function deserialize(row) {
  if (!row) return null;
  return {
    organizationId: row.organization_id,
    provider: row.provider,
    email: row.email,
    encryptedRefreshToken: row.encrypted_refresh_token,
    workbookId: row.workbook_id,
    workbookUrl: row.workbook_url,
    workbookMetadata: JSON.parse(row.workbook_metadata || '{}'),
    connectedAt: row.connected_at,
    lastSyncAt: row.last_sync_at,
    lastError: row.last_error,
  };
}

export function getSpreadsheetConnection(organizationId, provider) {
  const row = database.prepare(`SELECT * FROM spreadsheet_integrations
    WHERE organization_id = ? AND provider = ?`).get(organizationId, provider);
  return deserialize(row);
}

export function listSpreadsheetConnections(organizationId) {
  return database.prepare('SELECT * FROM spreadsheet_integrations WHERE organization_id = ?')
    .all(organizationId).map(deserialize);
}

export function saveSpreadsheetConnection(connection) {
  database.prepare(`INSERT INTO spreadsheet_integrations (
      organization_id, provider, email, encrypted_refresh_token, workbook_id, workbook_url, workbook_metadata
    ) VALUES (
      @organizationId, @provider, @email, @encryptedRefreshToken, @workbookId, @workbookUrl, @workbookMetadata
    ) ON CONFLICT(organization_id, provider) DO UPDATE SET
      email = excluded.email,
      encrypted_refresh_token = excluded.encrypted_refresh_token,
      workbook_id = excluded.workbook_id,
      workbook_url = excluded.workbook_url,
      workbook_metadata = excluded.workbook_metadata,
      connected_at = CURRENT_TIMESTAMP,
      last_sync_at = NULL,
      last_error = NULL`).run({
    ...connection,
    email: connection.email || null,
    workbookMetadata: JSON.stringify(connection.workbookMetadata || {}),
  });
}

export function updateSpreadsheetSync(organizationId, provider, error = null) {
  database.prepare(`UPDATE spreadsheet_integrations SET last_sync_at = CURRENT_TIMESTAMP, last_error = ?
    WHERE organization_id = ? AND provider = ?`).run(error, organizationId, provider);
}

export function deleteSpreadsheetConnection(organizationId, provider) {
  database.prepare('DELETE FROM spreadsheet_integrations WHERE organization_id = ? AND provider = ?')
    .run(organizationId, provider);
}
