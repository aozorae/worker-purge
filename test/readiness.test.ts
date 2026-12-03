import { createRequire } from "node:module";
import { describe, expect, it, vi } from "vitest";
import worker from "../src/index.js";
import { configurationIssues } from "../src/lib/readiness.js";
import { encryptSecret, sha256Hex } from "../src/lib/crypto.js";
import type { Env } from "../src/types.js";

const assets = { fetch: async (url: string) => new Response(new URL(url).pathname, { headers: { "content-type": "text/html" } }) } as unknown as Fetcher;
const secrets = { ADMIN_PASSWORD: "my-password", SESSION_SECRET: "s".repeat(32), MASTER_ENCRYPTION_KEY: "m".repeat(32), ASSETS: assets };
const get = (path: string, env: Env) => worker.fetch(new Request(`https://gateway.example${path}`), env, {} as ExecutionContext);

function database() {
  const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite");
  const sql = new DatabaseSync(":memory:");
  let unavailable = false;
  const prepare = (query: string, args: unknown[] = []): any => {
    if (unavailable) throw new Error("private database details must not leak");
    return {
      bind: (...values: unknown[]) => prepare(query, values),
      run: () => sql.prepare(query).run(...args),
      first: () => sql.prepare(query).get(...args),
      all: () => ({ results: sql.prepare(query).all(...args) }),
    };
  };
  const DB = { prepare, batch: async (statements: any[]) => {
    sql.exec("BEGIN");
    try { const results = statements.map(s => s.run()); sql.exec("COMMIT"); return results; }
    catch (error) { sql.exec("ROLLBACK"); throw error; }
  } } as unknown as D1Database;
  return { sql, env: { DB, ...secrets } as Env, offline: () => { unavailable = true; } };
}

describe("deployment readiness", () => {
  it("keeps liveness, the landing redirect and setup/admin assets available without touching D1", async () => {
    const prepare = vi.fn(() => { throw new Error("DB not ready"); });
    const env = { DB: { prepare }, ASSETS: assets } as unknown as Env;
    expect((await get("/health", env)).status).toBe(200);
    expect((await get("/", env)).headers.get("location")).toBe("https://gateway.example/admin");
    for (const [path, file] of [["/admin", "/admin.html"], ["/admin.html", "/admin.html"], ["/setup", "/setup.html"], ["/setup.html", "/setup.html"]]) {
      expect(await (await get(path!, env)).text()).toBe(file);
    }
    expect(prepare).not.toHaveBeenCalled();
  });

  it("returns actionable configuration errors without disclosing values", async () => {
    const env = { ADMIN_PASSWORD: " ", SESSION_SECRET: "private-short", MASTER_ENCRYPTION_KEY: "another-short", ASSETS: assets } as Env;
    const response = await get("/ready", env);
    expect(response.status).toBe(503);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const result = await response.json<any>();
    expect(result.checks).toEqual({ configuration: false, database: false });
    expect(result.issues.map((issue: any) => issue.field)).toEqual(expect.arrayContaining(["ADMIN_PASSWORD", "SESSION_SECRET", "MASTER_ENCRYPTION_KEY", "DB"]));
    expect(JSON.stringify(result)).not.toContain("private-short");
    expect(JSON.stringify(result)).not.toContain("another-short");
  });

  it("initializes an empty database and verifies connectivity on subsequent readiness checks", async () => {
    const fixture = database();
    try {
      const ready = await get("/ready", fixture.env);
      expect(ready.status).toBe(200);
      expect(await ready.json()).toEqual({ ok: true, checks: { configuration: true, database: true }, issues: [] });
      expect(fixture.sql.prepare("SELECT count(*) AS n FROM schema_migrations").get().n).toBe(2);
      fixture.offline();
      const down = await get("/ready", fixture.env);
      expect(down.status).toBe(503);
      const body = await down.text();
      expect(body).toContain("unavailable");
      expect(body).not.toContain("private database details");
    } finally { fixture.sql.close(); }
  });

  it("fails closed on database initialization errors instead of serving a misleading API result", async () => {
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const response = await get("/api/auth/me", { ...secrets } as Env);
      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({ error: { code: "database_unavailable", field: "DB" } });
    } finally { errorLog.mockRestore(); }
  });

  it("validates byte length, independent keys, and the supported Access-only configuration", () => {
    expect(configurationIssues({ ...secrets, SESSION_SECRET: "密".repeat(11) } as Env)).toEqual([]);
    expect(configurationIssues({ ...secrets, SESSION_SECRET: secrets.MASTER_ENCRYPTION_KEY } as Env)).toContainEqual(expect.objectContaining({ code: "duplicate", field: "MASTER_ENCRYPTION_KEY" }));
    expect(configurationIssues({ ...secrets, ADMIN_PASSWORD: "change-me" } as Env)).toContainEqual(expect.objectContaining({ field: "ADMIN_PASSWORD", code: "placeholder" }));
    const access = { ASSETS: assets, MASTER_ENCRYPTION_KEY: secrets.MASTER_ENCRYPTION_KEY, ACCESS_ONLY: "on", ACCESS_TEAM_DOMAIN: "team.cloudflareaccess.com", ACCESS_AUD: "aud" } as Env;
    expect(configurationIssues(access)).toEqual([]);
    expect(configurationIssues({ ...access, ACCESS_AUD: undefined })).toContainEqual(expect.objectContaining({ field: "ACCESS_AUD", code: "missing" }));
  });

  it("can log in immediately after initialization with the same byte-based secret validation", async () => {
    const fixture = database();
    try {
      fixture.env.SESSION_SECRET = "密".repeat(11);
      const response = await worker.fetch(new Request("https://gateway.example/api/auth/login", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: secrets.ADMIN_PASSWORD }),
      }), fixture.env, {} as ExecutionContext);
      expect(response.status).toBe(200);
      const cookie = response.headers.get("set-cookie")!;
      expect(cookie).toContain("HttpOnly; Secure; SameSite=Strict");
      const me = await worker.fetch(new Request("https://gateway.example/api/auth/me", { headers: { cookie } }), fixture.env, {} as ExecutionContext);
      expect(me.status).toBe(200);
    } finally { fixture.sql.close(); }
  });

  it.each([false, true])("adds CORS to successful chat responses without consuming the stream (stream=%s)", async (stream) => {
    const fixture = database();
    try {
      fixture.env.ALLOWED_ORIGIN = "https://client.example";
      await get("/ready", fixture.env);
      const encrypted = await encryptSecret("fixture-upstream-key", fixture.env.MASTER_ENCRYPTION_KEY!);
      fixture.sql.prepare("INSERT INTO upstreams(id,name,base_url,api_key_enc,overlay_enabled,created_at) VALUES(?,?,?,?,?,?)").run("upstream", "fixture", "https://upstream.example/v1", encrypted, 0, 0);
      fixture.sql.prepare("INSERT INTO api_keys(id,name,token_hash,upstream_ids,created_at) VALUES(?,?,?,?,?)").run("key", "fixture", await sha256Hex("gw_fixture"), '["upstream"]', 0);
      const body = stream
        ? 'data: {"choices":[{"delta":{"content":"fixture reply"}}]}\n\ndata: [DONE]\n\n'
        : JSON.stringify({ choices: [{ message: { content: "fixture reply" }, finish_reason: "stop" }] });
      vi.stubGlobal("fetch", vi.fn(async () => new Response(body, {
        headers: { "content-type": stream ? "text/event-stream" : "application/json", "x-upstream-test": "preserved" },
      })));
      const pending: Promise<unknown>[] = [];
      const response = await worker.fetch(new Request("https://gateway.example/v1/chat/completions", {
        method: "POST",
        headers: { authorization: "Bearer gw_fixture", origin: "https://client.example", "content-type": "application/json" },
        body: JSON.stringify({ model: "fixture", stream, messages: [{ role: "user", content: "hello" }] }),
      }), fixture.env, { waitUntil: (task: Promise<unknown>) => { pending.push(task); } } as ExecutionContext);
      expect(response.status).toBe(200);
      expect(response.headers.get("access-control-allow-origin")).toBe("https://client.example");
      expect(response.headers.get("access-control-allow-credentials")).toBe("true");
      expect(response.headers.get("vary")).toContain("Origin");
      expect(response.bodyUsed).toBe(false);
      expect(await response.text()).toBe(body);
      await Promise.all(pending);
    } finally { vi.unstubAllGlobals(); fixture.sql.close(); }
  });
});
