// 设置/计数器仓库（overlay 键位与 config.ts 对齐）
import type { OverlayConfig } from "../types.js";
import { SETTING_KEYS } from "../config.js";

export async function getSetting(db: D1Database, key: string): Promise<string | null> {
  const r = await db.prepare("SELECT value FROM settings WHERE key = ?").bind(key).first();
  return r ? (r.value as string) : null;
}

export async function setSetting(db: D1Database, key: string, value: string): Promise<void> {
  await db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(key, value).run();
}

export async function incrementCounter(db: D1Database, key: string): Promise<void> {
  await db.prepare("INSERT INTO settings (key, value) VALUES (?, '1') ON CONFLICT(key) DO UPDATE SET value = CAST(value AS INTEGER) + 1").bind(key).run();
}

export async function getCounter(db: D1Database, key: string): Promise<number> {
  const r = await getSetting(db, key);
  return Number(r ?? 0) || 0;
}

export async function getOverlaySettings(db: D1Database): Promise<OverlayConfig> {
  return {
    system: (await getSetting(db, SETTING_KEYS.system)) ?? "",
    tail: (await getSetting(db, SETTING_KEYS.tail)) ?? "",
    prefill: (await getSetting(db, SETTING_KEYS.prefill)) ?? "",
  };
}

export async function setOverlaySettings(db: D1Database, o: OverlayConfig): Promise<void> {
  await setSetting(db, SETTING_KEYS.system, o.system ?? "");
  await setSetting(db, SETTING_KEYS.tail, o.tail ?? "");
  await setSetting(db, SETTING_KEYS.prefill, o.prefill ?? "");
}
