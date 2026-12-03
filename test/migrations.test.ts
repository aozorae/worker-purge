import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { migrate } from "../src/lib/db.js";
import type { Env } from "../src/types.js";

function database() {
  const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite");
  const sql = new DatabaseSync(":memory:");
  let failNextAlter = false;
  let batches = 0;
  const binding = (): D1Database => {
    const prepare = (query: string, args: unknown[] = []): any => ({
      bind: (...values: unknown[]) => prepare(query, values),
      run: () => {
        if (failNextAlter && query.startsWith("ALTER TABLE")) {
          failNextAlter = false;
          throw new Error("injected migration error");
        }
        return sql.prepare(query).run(...args);
      },
      first: async () => sql.prepare(query).get(...args),
    });
    return {
      prepare,
      batch: async (statements: any[]) => {
        batches++;
        sql.exec("BEGIN");
        try {
          const results = statements.map((statement) => statement.run());
          sql.exec("COMMIT");
          return results;
        } catch (error) {
          sql.exec("ROLLBACK");
          throw error;
        }
      },
    } as unknown as D1Database;
  };
  return { sql, binding, batches: () => batches, failAlter: () => { failNextAlter = true; } };
}

describe("automatic D1 initialization", () => {
  it("shares one initialization across concurrent requests to the same binding", async () => {
    const fixture = database();
    try {
      const env = { DB: fixture.binding() } as Env;
      await Promise.all(Array.from({ length: 12 }, () => migrate(env)));
      expect(fixture.batches()).toBe(2);
      expect(fixture.sql.prepare("SELECT version FROM schema_migrations ORDER BY version").all().map((row: any) => row.version)).toEqual([1, 2]);
      expect(fixture.sql.prepare("SELECT capture_content FROM api_keys").all()).toEqual([]);
    } finally { fixture.sql.close(); }
  });

  it("recovers when separate isolates race to apply the same migration", async () => {
    const fixture = database();
    try {
      // 独立 binding 对象模拟各 isolate 的独立内存缓存，共享实际 SQLite 状态。
      await Promise.all([migrate({ DB: fixture.binding() } as Env), migrate({ DB: fixture.binding() } as Env)]);
      expect(fixture.batches()).toBeGreaterThan(2);
      expect(fixture.sql.prepare("SELECT count(*) AS n FROM schema_migrations").get().n).toBe(2);
      expect(fixture.sql.prepare("PRAGMA table_info(api_keys)").all().filter((row: any) => row.name === "capture_content")).toHaveLength(1);
    } finally { fixture.sql.close(); }
  });

  it("rolls back a failed migration marker and retries successfully on the next request", async () => {
    const fixture = database();
    try {
      const env = { DB: fixture.binding() } as Env;
      fixture.failAlter();
      await expect(migrate(env)).rejects.toThrow("injected migration error");
      expect(fixture.sql.prepare("SELECT version FROM schema_migrations").all().map((row: any) => row.version)).toEqual([1]);
      expect(fixture.sql.prepare("SELECT name FROM sqlite_master WHERE name = 'request_records'").get()).toBeUndefined();
      await expect(migrate(env)).resolves.toBeUndefined();
      expect(fixture.sql.prepare("SELECT count(*) AS n FROM schema_migrations").get().n).toBe(2);
    } finally { fixture.sql.close(); }
  });
});
