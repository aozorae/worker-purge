import { describe, it, expect, vi } from "vitest";
import worker from "../src/index.js";

vi.mock("../src/lib/db.js", async (load) => ({ ...await load<typeof import("../src/lib/db.js")>(), migrate: vi.fn() }));

const envAccess = {
  ACCESS_TEAM_DOMAIN: "team.cloudflareaccess.com",
  ACCESS_AUD: "aud-123,aud-456",
} as any;

const req = (path: string) => new Request("https://gw.local" + path);

describe("Cloudflare Access 门控", () => {
  it("面板页无 JWT → 403", async () => {
    const res = await worker.fetch(req("/admin"), envAccess, {} as any);
    expect(res.status).toBe(403);
    const body = (await res.json()) as any;
    expect(body.error.message).toContain("access");
  });

  it("面板静态资源无 JWT → 403", async () => {
    const res = await worker.fetch(req("/admin.js"), envAccess, {} as any);
    expect(res.status).toBe(403);
  });

  it("后台 API 无 JWT → 403", async () => {
    const res = await worker.fetch(req("/api/stats"), envAccess, {} as any);
    expect(res.status).toBe(403);
  });

  it("模型目录不需要 Access JWT，但要求网关密钥 → 401", async () => {
    const res = await worker.fetch(req("/v1/models"), envAccess, {} as any);
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ error: { message: "missing api key" } });
  });

  it("health 不受 Access 影响 → 200", async () => {
    const res = await worker.fetch(req("/health"), envAccess, {} as any);
    expect(res.status).toBe(200);
  });

  it("未配置 Access 时面板路径不被 403 拦截", async () => {
    const res = await worker.fetch(req("/admin"), {} as any, {} as any);
    expect(res.status).not.toBe(403);
  });
});
