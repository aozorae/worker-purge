import { describe, it, expect } from "vitest";
import { handleAdmin } from "../src/api/admin.js";

function req(body: unknown): Request {
  return new Request("https://gw.local/api/upstreams", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("admin 输入校验", () => {
  it("禁止 extraHeaders 覆盖认证头（400）", async () => {
    const res = await handleAdmin(
      req({ name: "h", baseUrl: "https://api.deepseek.com/v1", extraHeaders: { authorization: "x" } }),
      {} as any,
      new URL("https://gw.local/api/upstreams"),
      {},
    );
    expect(res.status).toBe(400);
    const body = (await res.json()) as any;
    expect(body.error.message).toContain("authorization");
  });

  it("拒绝非 https 上游（400）", async () => {
    const res = await handleAdmin(
      req({ name: "h", baseUrl: "http://127.0.0.1/x" }),
      {} as any,
      new URL("https://gw.local/api/upstreams"),
      {},
    );
    expect(res.status).toBe(400);
  });

  it("拒绝内网 IP（400）", async () => {
    const res = await handleAdmin(
      req({ name: "h", baseUrl: "https://169.254.169.254/latest" }),
      {} as any,
      new URL("https://gw.local/api/upstreams"),
      {},
    );
    expect(res.status).toBe(400);
  });

  it("DeepSeek 上游 key 不以 sk- 开头 → 400", async () => {
    const res = await handleAdmin(
      req({ name: "h", baseUrl: "https://api.deepseek.com/v1", apiKey: "79f510definitelynotadeepseekkey" }),
      {} as any,
      new URL("https://gw.local/api/upstreams"),
      {},
    );
    expect(res.status).toBe(400);
    const body = (await res.json()) as any;
    expect(body.error.message).toContain("sk-");
  });

  it("不允许密钥专属路由指向未授权的上游", async () => {
    const url = new URL("https://gw.local/api/keys");
    const request = new Request(url, {
      method: "POST",
      body: JSON.stringify({ name: "my key", upstreamIds: ["deepseek"], modelRoutes: [{ model: "*", upstreamId: "other" }] }),
    });
    const res = await handleAdmin(request, {} as any, url, {});
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: { message: "key modelRoutes must target an allowed upstream" } });
  });
});
