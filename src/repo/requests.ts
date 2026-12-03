import { now } from '../lib/db.js';
import { encryptSecret, decryptSecret } from '../lib/crypto.js';
import type { Env } from '../types.js';

export const retentionStart = () => now() - 7 * 86400;
export interface RequestMeta { ts: number; model: string; upstream: string; status: number; stream: boolean; applied: boolean | null }
export interface Transcript { user: string; assistant: string; partial: boolean }

export async function recordRequest(env: Env, r: RequestMeta, text?: Transcript) {
  const cipher = text ? await encryptSecret(JSON.stringify(text), env.MASTER_ENCRYPTION_KEY ?? '') : null;
  await env.DB.prepare('INSERT INTO request_records(ts,model,upstream,status,stream,applied,transcript) VALUES(?,?,?,?,?,?,?)')
    .bind(r.ts, r.model.slice(0, 256), r.upstream, r.status, Number(r.stream), r.applied === null ? null : Number(r.applied), cipher).run();
}

export async function listRequests(db: D1Database, before: number, limit: number) {
  const { results } = await db.prepare(`SELECT id,ts,model,upstream,status,stream,transcript IS NOT NULL AS captured
    FROM request_records WHERE ts > ? AND id < ? ORDER BY id DESC LIMIT ?`).bind(retentionStart(), before, limit + 1).all();
  const items = results.slice(0, limit);
  return { items, next: results.length > limit ? items.at(-1)?.id : null };
}

export async function readRequest(env: Env, id: number) {
  const row = await env.DB.prepare('SELECT id,ts,model,upstream,status,stream,transcript FROM request_records WHERE id=? AND ts>?')
    .bind(id, retentionStart()).first();
  if (!row) return null;
  const { transcript, ...meta } = row;
  return { ...meta, text: transcript ? JSON.parse(await decryptSecret(String(transcript), env.MASTER_ENCRYPTION_KEY ?? '')) : null };
}

export async function purgeExpired(db: D1Database) {
  // Sweep one hourly interval ahead so rows reach their seventh day already removed.
  const cutoff = retentionStart() + 3600;
  await db.batch(['audit_log','request_records'].map(table => db.prepare(`DELETE FROM ${table} WHERE ts<=?`).bind(cutoff)));
}
