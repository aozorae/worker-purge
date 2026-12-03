// 运行时迁移语句源 + 版本化迁移列表。与 src/migrations/0001_init.sql 保持一致。
export const SCHEMA_STATEMENTS: string[] = [
  `CREATE TABLE IF NOT EXISTS upstreams (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    base_url TEXT NOT NULL,
    provider TEXT NOT NULL DEFAULT 'openai',
    api_key_enc TEXT NOT NULL DEFAULT '',
    api_key_hint TEXT NOT NULL DEFAULT '',
    extra_headers TEXT NOT NULL DEFAULT '{}',
    overlay_enabled INTEGER NOT NULL DEFAULT 1,
    enabled INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS api_keys (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    upstream_ids TEXT NOT NULL DEFAULT '[]',
    model_routes TEXT NOT NULL DEFAULT '[]',
    model_allowlist TEXT,
    rate_limit_per_min INTEGER NOT NULL DEFAULT 0,
    quota_total INTEGER NOT NULL DEFAULT 0,
    quota_used INTEGER NOT NULL DEFAULT 0,
    enabled INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL,
    last_used_at INTEGER
  )`,
  `CREATE TABLE IF NOT EXISTS routes (
    id TEXT PRIMARY KEY,
    model_pattern TEXT NOT NULL,
    upstream_id TEXT NOT NULL,
    priority INTEGER NOT NULL DEFAULT 0,
    enabled INTEGER NOT NULL DEFAULT 1
  )`,
  `CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS audit_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ts INTEGER NOT NULL,
    actor TEXT NOT NULL,
    action TEXT NOT NULL,
    detail TEXT NOT NULL DEFAULT '',
    ip TEXT NOT NULL DEFAULT ''
  )`,
  `CREATE INDEX IF NOT EXISTS idx_api_keys_token ON api_keys(token_hash)`,
  `CREATE INDEX IF NOT EXISTS idx_routes_pattern ON routes(model_pattern)`,
  `CREATE INDEX IF NOT EXISTS idx_audit_ts ON audit_log(ts)`,
];

/** 版本化迁移：每次 schema 变更追加一项，migrate() 按 version 只应用未执行过的。 */
export const MIGRATIONS: { version: number; statements: string[] }[] = [
  { version: 1, statements: SCHEMA_STATEMENTS },
  { version: 2, statements: [
    `CREATE TABLE IF NOT EXISTS request_records (id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, model TEXT NOT NULL, upstream TEXT NOT NULL, status INTEGER NOT NULL, stream INTEGER NOT NULL, applied INTEGER, transcript TEXT)`,
    `CREATE INDEX IF NOT EXISTS idx_requests_ts ON request_records(ts)`,
    `ALTER TABLE api_keys ADD COLUMN capture_content INTEGER NOT NULL DEFAULT 0`,
    `DELETE FROM audit_log WHERE ts <= unixepoch() - 604800`,
  ] },
];
