import { now } from "../lib/db.js";
import { retentionStart } from './requests.js';

export interface AuditEntry {
  actor: string;
  action: string;
  detail?: string;
  ip?: string;
}

export async function logAudit(db: D1Database, a: AuditEntry): Promise<void> {
  await db.prepare("INSERT INTO audit_log (ts, actor, action, detail, ip) VALUES (?, ?, ?, ?, ?)").bind(now(), a.actor, a.action, a.detail ?? "", a.ip ?? "").run();
}

export async function listAudit(db: D1Database, limit = 100): Promise<any[]> {
  const res = await db.prepare("SELECT * FROM audit_log WHERE ts > ? AND action != 'chat' ORDER BY id DESC LIMIT ?").bind(retentionStart(), limit).all();
  return res.results ?? [];
}
