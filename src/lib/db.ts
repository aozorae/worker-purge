import type { Env } from "../types.js";
import { MIGRATIONS } from "../migrations/schema.js";

export function now(): number {
  return Math.floor(Date.now() / 1000);
}

export function uuid(): string {
  return crypto.randomUUID();
}

/**
 * 版本化迁移：schema_migrations 记录已应用版本，只执行未执行过的增量。
 * 新增迁移时在 schema.ts 的 MIGRATIONS 追加 { version, statements } 即可。
 */
const migrationsByDatabase = new WeakMap<D1Database, Promise<void>>();

/** 同一绑定共用初始化任务；失败不缓存，修正配置或临时故障后可再次尝试。 */
export function migrate(env: Env): Promise<void> {
  const db = env.DB;
  if (!db || typeof db.prepare !== "function" || typeof db.batch !== "function") {
    return Promise.reject(new Error("DB binding unavailable"));
  }
  const pending = migrationsByDatabase.get(db);
  if (pending) return pending;
  const task = applyMigrations(db).catch((error: unknown) => {
    migrationsByDatabase.delete(db);
    throw error;
  });
  migrationsByDatabase.set(db, task);
  return task;
}

async function applyMigrations(db: D1Database): Promise<void> {
  await db.prepare(
    `CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)`,
  ).run();

  for (const m of MIGRATIONS) {
    const applied = await db.prepare("SELECT 1 FROM schema_migrations WHERE version = ?").bind(m.version).first();
    if (applied) continue;
    try {
      // D1 batch 在事务中执行。先插入唯一版本标记，让竞争的 isolate 在执行
      // ALTER TABLE 等非幂等语句前失败；任何 DDL 失败都会连同标记一起回滚。
      await db.batch([
        db.prepare("INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)").bind(m.version, now()),
        ...m.statements.map((s) => db.prepare(s)),
      ]);
    } catch (error) {
      // 只有另一个 isolate 已成功提交本版本时才忽略异常。真实迁移失败继续上抛。
      const committed = await db.prepare("SELECT 1 FROM schema_migrations WHERE version = ?").bind(m.version).first();
      if (!committed) throw error;
    }
  }
}

export function parseJson<T>(s: string | null | undefined, fallback: T): T {
  if (!s) return fallback;
  try {
    return JSON.parse(s) as T;
  } catch {
    return fallback;
  }
}
