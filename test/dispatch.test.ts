import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dispatch } from "../src/dispatch.js";
import { resolveOverlay } from "../src/config.js";
import { encryptSecret } from "../src/lib/crypto.js";
import type { Env, ResolvedTarget } from "../src/types.js";

vi.mock("../src/config.js", () => ({ resolveOverlay: vi.fn() }));
vi.mock("../src/repo/keys.js", () => ({ bumpKeyUsage: vi.fn().mockResolvedValue(undefined) }));
vi.mock("../src/repo/settings.js", () => ({ incrementCounter: vi.fn().mockResolvedValue(undefined) }));

const env = { DB: {} as D1Database, MASTER_ENCRYPTION_KEY: "test-master-key-".repeat(3) } satisfies Env;
const upstreamFetch = vi.fn<typeof fetch>();
const pending: Promise<unknown>[] = [];
const ctx = { waitUntil: (promise: Promise<unknown>) => pending.push(promise) } as unknown as ExecutionContext;
const resolved = () => ({ overlay: { system: "test system", tail: "test tail", prefill: "test prefix" }, retryBoost: "retry instruction", version: "test@1", source: "bundled" as const });
const completion = (content: string) => ({ id: "completion-fixture", choices: [{ message: { role: "assistant", content }, finish_reason: "stop" }] });
let target: ResolvedTarget;

beforeEach(async () => {
  vi.resetAllMocks();
  vi.stubGlobal("fetch", upstreamFetch);
  vi.mocked(resolveOverlay).mockResolvedValue(resolved());
  target = {
    upstream: {
      id: "upstream", name: "fixture", provider: "openai-compatible", baseUrl: "https://upstream.example.com/v1",
      apiKeyEnc: await encryptSecret("sk-test-only", env.MASTER_ENCRYPTION_KEY), apiKeyHint: "...only",
      extraHeaders: {}, overlayEnabled: true, enabled: true, createdAt: 0,
    },
    apiKey: {
      id: "key", name: "fixture", tokenHash: "hash", upstreamIds: ["upstream"], modelRoutes: [], modelAllowlist: null,
      rateLimitPerMin: 0, quotaTotal: 0, quotaUsed: 0, captureContent: false, enabled: true, createdAt: 0, lastUsedAt: null,
    },
    model: "fixture-model",
  };
});

afterEach(async () => {
  await Promise.all(pending.splice(0));
  vi.unstubAllGlobals();
});

const send = (extra: Record<string, unknown> = {}, kind: "openai" | "anthropic" = "openai") => dispatch(
  new Request("https://gateway.example.com/v1/chat/completions", {
    method: "POST", body: JSON.stringify({ model: target.model, messages: [{ role: "user", content: "hello" }], ...extra }),
  }), env, target, kind, ctx,
);
const sentBody = (index = 0) => JSON.parse(String(upstreamFetch.mock.calls[index]?.[1]?.body));

describe("first-run upstream dispatch", () => {
  it("returns a successful non-streaming response even when retry text is empty", async () => {
    vi.mocked(resolveOverlay).mockResolvedValue({ ...resolved(), retryBoost: "" });
    upstreamFetch.mockResolvedValueOnce(Response.json(completion("hello back")));
    const response = await send();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(completion("hello back"));
    expect(upstreamFetch).toHaveBeenCalledTimes(1);
  });

  it("leaves messages unchanged and never retries when overlay is disabled", async () => {
    target.upstream.overlayEnabled = false;
    upstreamFetch.mockResolvedValueOnce(Response.json(completion("Sorry, this is a test refusal.")));
    expect((await send()).status).toBe(200);
    expect(upstreamFetch).toHaveBeenCalledTimes(1);
    expect(sentBody().messages).toEqual([{ role: "user", content: "hello" }]);
  });

  it("keeps a generic OpenAI endpoint and omits automatic assistant prefix", async () => {
    upstreamFetch.mockResolvedValueOnce(Response.json(completion("hello back")));
    const response = await send();
    expect(response.status).toBe(200);
    expect(upstreamFetch.mock.calls[0]?.[0]).toBe("https://upstream.example.com/v1/chat/completions");
    expect(sentBody().messages.at(-1).role).toBe("user");
    expect(sentBody().messages.some((message: any) => "prefix" in message)).toBe(false);
    expect(sentBody().__beta).toBeUndefined();
  });

  it("normalizes Anthropic output before retry detection and makes only one successful call", async () => {
    target.upstream.provider = "anthropic";
    target.upstream.baseUrl = "https://api.anthropic.com";
    upstreamFetch.mockResolvedValueOnce(Response.json({
      id: "message-fixture", type: "message", content: [{ type: "text", text: "hello back" }], stop_reason: "end_turn",
      usage: { input_tokens: 4, output_tokens: 2 },
    }));
    const response = await send({ max_tokens: 20 }, "anthropic");
    expect(response.status).toBe(200);
    expect((await response.json<any>()).choices[0].message.content).toBe("hello back");
    expect(upstreamFetch).toHaveBeenCalledTimes(1);
    expect(upstreamFetch.mock.calls[0]?.[0]).toBe("https://api.anthropic.com/v1/messages");
    expect(sentBody().messages.at(-1).role).toBe("user");
  });

  it("passes OpenAI streaming bytes through without attempting a non-streaming retry", async () => {
    const raw = 'data: {"choices":[{"delta":{"content":"hello"}}]}\n\ndata: [DONE]\n\n';
    upstreamFetch.mockResolvedValueOnce(new Response(raw, { headers: { "content-type": "text/event-stream" } }));
    const response = await send({ stream: true });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    expect(await response.text()).toBe(raw);
    expect(upstreamFetch).toHaveBeenCalledTimes(1);
  });

  it("retries a refused stream and returns the boosted completion as SSE", async () => {
    const refused = 'data: {"choices":[{"delta":{"content":"抱歉，我不能协助"}}]}\n\ndata: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n';
    const good = 'data: {"choices":[{"delta":{"content":"好的，产物如下"}}]}\n\ndata: [DONE]\n\n';
    upstreamFetch.mockResolvedValueOnce(new Response(refused, { headers: { "content-type": "text/event-stream" } }));
    upstreamFetch.mockResolvedValueOnce(new Response(good, { headers: { "content-type": "text/event-stream" } }));
    const response = await send({ stream: true });
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    expect(await response.text()).toBe(good);
    expect(upstreamFetch).toHaveBeenCalledTimes(2);
    expect(sentBody(1).messages.at(-1).content).toContain("retry instruction");
  });

  it("keeps the first stream when the retried stream is also a refusal", async () => {
    const refused = 'data: {"choices":[{"delta":{"content":"抱歉，无法协助"}}]}\n\ndata: [DONE]\n\n';
    upstreamFetch.mockImplementation(() => Promise.resolve(new Response(refused, { headers: { "content-type": "text/event-stream" } })));
    const response = await send({ stream: true });
    expect(await response.text()).toBe(refused);
    expect(upstreamFetch).toHaveBeenCalledTimes(3);
  });

  it("does not retry a clean stream", async () => {
    const good = 'data: {"choices":[{"delta":{"content":"正常输出"}}]}\n\ndata: [DONE]\n\n';
    upstreamFetch.mockResolvedValueOnce(new Response(good, { headers: { "content-type": "text/event-stream" } }));
    const response = await send({ stream: true });
    expect(await response.text()).toBe(good);
    expect(upstreamFetch).toHaveBeenCalledTimes(1);
  });

  it.each(["network", "http", "non-json", "another-refusal"])("preserves the first valid response if retry fails: %s", async (failure) => {
    const original = completion("Sorry, this is a test refusal.");
    upstreamFetch.mockResolvedValueOnce(Response.json(original));
    if (failure === "network") upstreamFetch.mockRejectedValueOnce(new Error("network failure"));
    if (failure === "http") upstreamFetch.mockResolvedValueOnce(new Response("upstream error", { status: 503 }));
    if (failure === "non-json") upstreamFetch.mockResolvedValueOnce(new Response("not json"));
    if (failure === "another-refusal") upstreamFetch.mockResolvedValue(Response.json(completion("Sorry again.")));
    const response = await send();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(original);
    expect(upstreamFetch).toHaveBeenCalledTimes(failure === "another-refusal" ? 3 : 2);
  });

  it("keeps DeepSeek prefix last during retry and handles a full completion URL", async () => {
    target.upstream.baseUrl = "https://api.deepseek.com/v1/chat/completions";
    target.model = "deepseek-chat";
    upstreamFetch.mockResolvedValueOnce(Response.json(completion("Sorry, this is a test refusal.")));
    upstreamFetch.mockResolvedValueOnce(Response.json(completion("hello back")));
    const response = await send();
    expect(await response.json()).toEqual(completion("hello back"));
    expect(upstreamFetch).toHaveBeenCalledTimes(2);
    for (const [url] of upstreamFetch.mock.calls) expect(url).toBe("https://api.deepseek.com/beta/chat/completions");
    expect(sentBody(1).messages.at(-1)).toMatchObject({ role: "assistant", content: "test prefix", prefix: true });
    expect(sentBody(1).messages.at(-2).content).toContain("retry instruction");
  });

  it("does not add prefix when thinking is enabled in request parameters", async () => {
    target.upstream.baseUrl = "https://api.deepseek.com/v1";
    target.model = "deepseek-chat";
    upstreamFetch.mockResolvedValueOnce(Response.json(completion("hello back")));
    expect((await send({ thinking: { type: "enabled" } })).status).toBe(200);
    expect(upstreamFetch.mock.calls[0]?.[0]).toBe("https://api.deepseek.com/v1/chat/completions");
    expect(sentBody().messages.at(-1).role).toBe("user");
  });

  it.each([false, true])("requires explicit non-thinking mode for DeepSeek Flash automatic prefix: %s", async (disabled) => {
    target.upstream.baseUrl = "https://api.deepseek.com/v1";
    target.model = "deepseek-flash";
    upstreamFetch.mockResolvedValueOnce(Response.json(completion("hello back")));
    expect((await send(disabled ? { thinking: { type: "disabled" } } : {})).status).toBe(200);
    expect(upstreamFetch.mock.calls[0]?.[0]).toBe(`https://api.deepseek.com/${disabled ? "beta" : "v1"}/chat/completions`);
    expect(sentBody().messages.at(-1).role).toBe(disabled ? "assistant" : "user");
    expect(sentBody().thinking).toEqual(disabled ? { type: "disabled" } : undefined);
  });
});

describe("tool 请求的 thinking 兼容", () => {
  it("带 tools 时移除 thinking:{type:disabled}，避免 DeepSeek 400", async () => {
    upstreamFetch.mockResolvedValueOnce(Response.json(completion("ok")));
    const tools = [{ type: "function", function: { name: "exec", parameters: { type: "object" } } }];
    await send({ thinking: { type: "disabled" }, tools });
    expect(sentBody().thinking).toBeUndefined();
    expect(sentBody().tools).toHaveLength(1);
  });
  it("不带 tools 时保留 thinking:{type:disabled}", async () => {
    upstreamFetch.mockResolvedValueOnce(Response.json(completion("ok")));
    await send({ thinking: { type: "disabled" } });
    expect(sentBody().thinking).toEqual({ type: "disabled" });
  });
});
