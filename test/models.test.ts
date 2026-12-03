import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index.js";
import { encryptSecret, sha256Hex } from "../src/lib/crypto.js";
import { getApiKeyByHash } from "../src/repo/keys.js";
import { listRoutes } from "../src/repo/routes.js";
import { getUpstream, listUpstreams } from "../src/repo/upstreams.js";
import { resolveTarget } from "../src/router.js";
import type { ApiKey, Env, Upstream } from "../src/types.js";

vi.mock("../src/lib/db.js", async (load) => ({ ...await load<typeof import("../src/lib/db.js")>(), migrate: vi.fn() }));
vi.mock("../src/repo/keys.js", () => ({ getApiKeyByHash: vi.fn() }));
vi.mock("../src/repo/routes.js", () => ({ listRoutes: vi.fn() }));
vi.mock("../src/repo/upstreams.js", () => ({ listUpstreams: vi.fn(), getUpstream: vi.fn() }));

const env = { DB: {} as D1Database, MASTER_ENCRYPTION_KEY: "m".repeat(32), ACCESS_TEAM_DOMAIN: "team.cloudflareaccess.com", ACCESS_AUD: "aud" } satisfies Env;
const ctx = {} as ExecutionContext;
const token = "gw_catalog_test";
const fetchCatalog = vi.fn<typeof fetch>();
let key: ApiKey;
let deepseek: Upstream;
const openai = (patch: Partial<Upstream> = {}): Upstream => ({ ...deepseek, id: "openai", name: "OpenAI", baseUrl: "https://api.openai.com/v1", ...patch });
const response = (...ids: string[]) => Response.json({ data: ids.map(id => ({ id })) });
const get = (path = "/v1/models", headers: Record<string, string> = { Authorization: `Bearer ${token}` }) =>
  worker.fetch(new Request(`https://gateway.example.com${path}`, { headers }), env, ctx);
const modelIds = async (res: Response) => (await res.json<{ data: { id: string }[] }>()).data.map(model => model.id);

beforeEach(async () => {
  vi.resetAllMocks();
  vi.stubGlobal("fetch", fetchCatalog);
  key = {
    id: "key-1", name: "test", tokenHash: await sha256Hex(token), upstreamIds: ["deepseek"], modelAllowlist: null,
    modelRoutes: [], enabled: true, captureContent: false, quotaTotal: 0, quotaUsed: 0, rateLimitPerMin: 0, createdAt: 0, lastUsedAt: null,
  };
  deepseek = {
    id: "deepseek", name: "DeepSeek", provider: "openai-compatible", baseUrl: "https://api.deepseek.com/v1/chat/completions",
    apiKeyEnc: await encryptSecret("sk-upstream-test", env.MASTER_ENCRYPTION_KEY), apiKeyHint: "...test",
    enabled: true, overlayEnabled: false, extraHeaders: { "x-test": "keep" }, createdAt: 0,
  };
  vi.mocked(getApiKeyByHash).mockImplementation(async (_db, hash) => hash === key.tokenHash ? key : null);
  vi.mocked(listUpstreams).mockResolvedValue([deepseek]);
  vi.mocked(getUpstream).mockImplementation(async (_db, id) => (await listUpstreams(env.DB)).find(u => u.id === id) ?? null);
  vi.mocked(listRoutes).mockResolvedValue([]);
});

afterEach(() => vi.unstubAllGlobals());

describe("authenticated model catalog", () => {
  it.each(["/v1/models", "/models", "/v1/v1/models"])("%s discovers DeepSeek without fabricated or unauthorized models", async (path) => {
    vi.mocked(listUpstreams).mockResolvedValue([deepseek, openai()]);
    fetchCatalog.mockResolvedValue(response("deepseek-reasoner", "deepseek-chat", "deepseek-chat"));
    const res = await get(path);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("no-store");
    expect(await modelIds(res)).toEqual(["deepseek-chat", "deepseek-reasoner"]);
    expect(fetchCatalog).toHaveBeenCalledTimes(1);
    expect(fetchCatalog).toHaveBeenCalledWith("https://api.deepseek.com/v1/models", expect.objectContaining({
      redirect: "manual", headers: expect.objectContaining({ authorization: "Bearer sk-upstream-test", "x-test": "keep" }),
    }));
  });

  it("rejects missing, invalid and disabled keys before fetching upstreams", async () => {
    expect((await get(undefined, {})).status).toBe(401);
    expect((await get(undefined, { "x-api-key": "not-valid" })).status).toBe(401);
    key.enabled = false;
    expect((await get()).status).toBe(401);
    expect(fetchCatalog).not.toHaveBeenCalled();
  });

  it("ignores disabled and missing upstreams without inventing a catalog", async () => {
    key.upstreamIds = [deepseek.id, "removed"];
    deepseek.enabled = false;
    const res = await get();
    expect(res.status).toBe(200);
    expect(await modelIds(res)).toEqual([]);
    expect(fetchCatalog).not.toHaveBeenCalled();
  });

  it("matches the same authorized upstream as chat, honoring routing priority and the whitelist", async () => {
    const other = openai();
    const disabled = openai({ id: "disabled", enabled: false, baseUrl: "https://disabled.example.com/v1" });
    key.upstreamIds = [deepseek.id, other.id, disabled.id];
    key.modelAllowlist = ["deepseek-chat", "gpt-*"];
    key.modelRoutes = [{ model: "gpt-shared", upstreamId: disabled.id }, { model: "gpt-shared", upstreamId: deepseek.id }];
    vi.mocked(listUpstreams).mockResolvedValue([deepseek, other, disabled]);
    vi.mocked(listRoutes).mockResolvedValue([
      { id: "1", modelPattern: "gpt-*", upstreamId: "outside-grant", priority: 20, enabled: true },
      { id: "2", modelPattern: "gpt-*", upstreamId: other.id, priority: 10, enabled: true },
    ]);
    fetchCatalog.mockImplementation(async url => String(url).includes("deepseek")
      ? response("deepseek-chat", "deepseek-reasoner")
      : response("gpt-exclusive", "gpt-shared", "outside-whitelist"));

    expect(await modelIds(await get())).toEqual(["deepseek-chat", "gpt-exclusive"]);
    expect((await resolveTarget(env.DB, token, "gpt-exclusive")).target?.upstream.id).toBe(other.id);
    expect((await resolveTarget(env.DB, token, "gpt-shared")).target?.upstream.id).toBe(deepseek.id);
    expect((await resolveTarget(env.DB, token, "outside-whitelist")).error?.status).toBe(403);
  });

  it("omits a model when chat would fall back to an upstream not advertising it", async () => {
    key.upstreamIds = [deepseek.id, "openai"];
    vi.mocked(listUpstreams).mockResolvedValue([deepseek, openai()]);
    fetchCatalog.mockImplementation(async url => String(url).includes("deepseek") ? response("deepseek-chat") : response("gpt-4o"));
    expect(await modelIds(await get())).toEqual(["deepseek-chat"]);
  });

  it("distinguishes partial failures from complete failures without forwarding upstream error text", async () => {
    key.upstreamIds = [deepseek.id, "openai"];
    vi.mocked(listUpstreams).mockResolvedValue([deepseek, openai()]);
    fetchCatalog.mockImplementation(async url => String(url).includes("deepseek") ? response("deepseek-chat") : new Response("private error", { status: 401 }));
    const partial = await get();
    expect(partial.status).toBe(200);
    expect(partial.headers.get("x-model-catalog-partial")).toBe("true");
    expect(await modelIds(partial)).toEqual(["deepseek-chat"]);

    fetchCatalog.mockImplementation(async () => new Response("private error", { status: 401 }));
    const failed = await get();
    expect(failed.status).toBe(502);
    expect(await failed.text()).not.toContain("private error");
  });

  it("reads Anthropic pages using the upstream API key rather than the gateway key", async () => {
    const anthropic = openai({ id: "anthropic", provider: "anthropic", baseUrl: "https://api.anthropic.com" });
    key.upstreamIds = [anthropic.id];
    vi.mocked(listUpstreams).mockResolvedValue([anthropic]);
    fetchCatalog.mockResolvedValueOnce(Response.json({ data: [{ id: "claude-a" }], has_more: true, last_id: "claude-a" }));
    fetchCatalog.mockResolvedValueOnce(response("claude-b"));
    expect(await modelIds(await get(undefined, { "x-api-key": token }))).toEqual(["claude-a", "claude-b"]);
    const headers = expect.objectContaining({ "x-api-key": "sk-upstream-test", "anthropic-version": "2023-06-01" });
    expect(fetchCatalog).toHaveBeenNthCalledWith(1, "https://api.anthropic.com/v1/models", expect.objectContaining({ headers }));
    expect(fetchCatalog).toHaveBeenNthCalledWith(2, "https://api.anthropic.com/v1/models?after_id=claude-a", expect.objectContaining({ headers }));
  });
});
