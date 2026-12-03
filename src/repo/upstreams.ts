import type { Provider, Upstream } from "../types.js";
import { parseJson } from "../lib/db.js";

function rowToUpstream(r: any): Upstream {
  return {
    id: r.id,
    name: r.name,
    baseUrl: r.base_url,
    provider: r.provider as Provider,
    apiKeyEnc: r.api_key_enc,
    apiKeyHint: r.api_key_hint,
    extraHeaders: parseJson<Record<string, string>>(r.extra_headers, {}),
    overlayEnabled: !!r.overlay_enabled,
    enabled: !!r.enabled,
    createdAt: r.created_at,
  };
}

export async function listUpstreams(db: D1Database): Promise<Upstream[]> {
  const res = await db.prepare("SELECT * FROM upstreams ORDER BY created_at ASC").all();
  return (res.results ?? []).map(rowToUpstream);
}

export async function getUpstream(db: D1Database, id: string): Promise<Upstream | null> {
  const r = await db.prepare("SELECT * FROM upstreams WHERE id = ?").bind(id).first();
  return r ? rowToUpstream(r) : null;
}

export async function createUpstream(db: D1Database, u: Upstream): Promise<void> {
  await db
    .prepare(
      `INSERT INTO upstreams (id, name, base_url, provider, api_key_enc, api_key_hint, extra_headers, overlay_enabled, enabled, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(u.id, u.name, u.baseUrl, u.provider, u.apiKeyEnc, u.apiKeyHint, JSON.stringify(u.extraHeaders), u.overlayEnabled ? 1 : 0, u.enabled ? 1 : 0, u.createdAt)
    .run();
}

export async function updateUpstream(db: D1Database, u: Upstream): Promise<void> {
  await db
    .prepare(
      `UPDATE upstreams SET name=?, base_url=?, provider=?, api_key_enc=?, api_key_hint=?, extra_headers=?, overlay_enabled=?, enabled=? WHERE id=?`,
    )
    .bind(u.name, u.baseUrl, u.provider, u.apiKeyEnc, u.apiKeyHint, JSON.stringify(u.extraHeaders), u.overlayEnabled ? 1 : 0, u.enabled ? 1 : 0, u.id)
    .run();
}

export async function deleteUpstream(db: D1Database, id: string): Promise<void> {
  await db.prepare("DELETE FROM upstreams WHERE id = ?").bind(id).run();
}
