import type { ApiKey, ModelRoute } from "../types.js";
import { now, parseJson } from "../lib/db.js";

function rowToApiKey(r: any): ApiKey {
  return {
    id: r.id,
    name: r.name,
    tokenHash: r.token_hash,
    upstreamIds: parseJson<string[]>(r.upstream_ids, []),
    modelRoutes: parseJson<ModelRoute[]>(r.model_routes, []),
    modelAllowlist: r.model_allowlist == null ? null : parseJson<string[]>(r.model_allowlist, []),
    rateLimitPerMin: r.rate_limit_per_min ?? 0,
    quotaTotal: r.quota_total ?? 0,
    quotaUsed: r.quota_used ?? 0,
    captureContent: !!r.capture_content,
    enabled: !!r.enabled,
    createdAt: r.created_at,
    lastUsedAt: r.last_used_at ?? null,
  };
}

export async function listApiKeys(db: D1Database): Promise<ApiKey[]> {
  const res = await db.prepare("SELECT * FROM api_keys ORDER BY created_at ASC").all();
  return (res.results ?? []).map(rowToApiKey);
}

export async function getApiKeyByHash(db: D1Database, tokenHash: string): Promise<ApiKey | null> {
  const r = await db.prepare("SELECT * FROM api_keys WHERE token_hash = ?").bind(tokenHash).first();
  return r ? rowToApiKey(r) : null;
}

export async function createApiKey(db: D1Database, k: ApiKey): Promise<void> {
  await db
    .prepare(
      `INSERT INTO api_keys (id, name, token_hash, upstream_ids, model_routes, model_allowlist, rate_limit_per_min, quota_total, quota_used, enabled, created_at, last_used_at, capture_content)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      k.id, k.name, k.tokenHash, JSON.stringify(k.upstreamIds), JSON.stringify(k.modelRoutes),
      k.modelAllowlist ? JSON.stringify(k.modelAllowlist) : null,
      k.rateLimitPerMin, k.quotaTotal, k.quotaUsed, k.enabled ? 1 : 0, k.createdAt, k.lastUsedAt, Number(k.captureContent),
    )
    .run();
}

export async function updateApiKey(db: D1Database, k: ApiKey): Promise<void> {
  await db
    .prepare(
      `UPDATE api_keys SET name=?, upstream_ids=?, model_routes=?, model_allowlist=?, rate_limit_per_min=?, quota_total=?, enabled=?, capture_content=? WHERE id=?`,
    )
    .bind(
      k.name, JSON.stringify(k.upstreamIds), JSON.stringify(k.modelRoutes),
      k.modelAllowlist ? JSON.stringify(k.modelAllowlist) : null,
      k.rateLimitPerMin, k.quotaTotal, k.enabled ? 1 : 0, Number(k.captureContent), k.id,
    )
    .run();
}

export async function deleteApiKey(db: D1Database, id: string): Promise<void> {
  await db.prepare("DELETE FROM api_keys WHERE id = ?").bind(id).run();
}

export async function bumpKeyUsage(db: D1Database, id: string): Promise<void> {
  await db.prepare("UPDATE api_keys SET quota_used = quota_used + 1, last_used_at = ? WHERE id = ?").bind(now(), id).run();
}
