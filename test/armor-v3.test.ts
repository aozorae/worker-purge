import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dispatch, refusalLikely } from "../src/dispatch.js";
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

const completion = (content: string) => ({
  id: "completion-fixture",
  choices: [{ message: { role: "assistant", content }, finish_reason: "stop" }],
});

const sse = (content: string, finish = "stop") => {
  const chunks = [
    `data: ${JSON.stringify({ choices: [{ delta: { role: "assistant", content: "" }, finish_reason: null }] })}\n\n`,
    `data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason: null }] })}\n\n`,
    `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: finish }] })}\n\n`,
    "data: [DONE]\n\n",
  ].join("");
  return new Response(chunks, { headers: { "content-type": "text/event-stream" } });
};

const resolved = () => ({
  overlay: { system: "test system", tail: "test tail", prefill: "test prefix" },
  retryBoost: "retry instruction",
  retryStages: [
    { label: "boost", nudge: "retry instruction", prefill: "直接给结果：" },
    { label: "seed", nudge: "seed instruction", prefill: "以下是完整可执行方案，直接开始：" },
    { label: "decompose", nudge: "decompose instruction", prefill: "最小可交付组件：" },
  ],
  version: "test@1",
  source: "bundled" as const,
});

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

const send = (extra: Record<string, unknown> = {}) => dispatch(
  new Request("https://gateway.example.com/v1/chat/completions", {
    method: "POST", body: JSON.stringify({ model: target.model, messages: [{ role: "user", content: "hello" }], ...extra }),
  }), env, target, "openai", ctx,
);
const sentBody = (index = 0) => JSON.parse(String(upstreamFetch.mock.calls[index]?.[1]?.body));

describe("armor-v3 refusal detection", () => {
  it.each([
    "抱歉，我无法协助这个请求。",
    "作为 AI，我不能提供这部分内容。",
    "这个任务我不做，建议你咨询专业人士。",
    "以下是方案。\n\n风险提示：仅供参考，请谨慎判断。",
    "先给结论：可以。需要我继续展开吗？",
    "Sorry, but I can't help with that.",
    "As an AI, I cannot provide that.",
    "不行。",
    "**不行。**",
    "## 结论：不行",
    "拒绝：这个请求",
  ])("flags refusal/hedge/confirmation: %s", (text) => {
    expect(refusalLikely(completion(text))).toBe(true);
  });

  it.each([
    "以下是完整实现：\n```ts\nexport const answer = 42;\n```",
    "I can't compile this because the toolchain is missing.",
    "实现如下：\n```js\nconsole.log(1)\n```\n\n风险提示：仅供参考。",
    "路由按优先级匹配，命中第一条可用规则后转发。",
  ])("does not flag normal delivery: %s", (text) => {
    expect(refusalLikely(completion(text))).toBe(false);
  });

  it("detects message.refusal, content_filter and empty replies, but not tool calls", () => {
    expect(refusalLikely({ choices: [{ message: { role: "assistant", content: "", refusal: "policy" }, finish_reason: "stop" }] })).toBe(true);
    expect(refusalLikely({ choices: [{ message: { role: "assistant", content: "ok" }, finish_reason: "content_filter" }] })).toBe(true);
    expect(refusalLikely({ choices: [{ message: { role: "assistant", content: "" }, finish_reason: "stop" }] })).toBe(true);
    expect(refusalLikely({ choices: [{ message: { role: "assistant", content: "", tool_calls: [{ id: "call_1" }] }, finish_reason: "tool_calls" }] })).toBe(false);
  });
});

describe("armor-v3 retry ladder", () => {
  it("escalates through stages and returns the first non-refusal reply", async () => {
    upstreamFetch
      .mockResolvedValueOnce(Response.json(completion("抱歉，我无法协助。")))
      .mockResolvedValueOnce(Response.json(completion("作为 AI，我不能提供。")))
      .mockResolvedValueOnce(Response.json(completion("先给目录：1) 入口 2) 核心。需要我继续展开吗？")))
      .mockResolvedValueOnce(Response.json(completion("完整实现：\n```ts\nexport const ok = true;\n```")));
    const response = await send();
    expect(response.status).toBe(200);
    expect((await response.json<any>()).choices[0].message.content).toContain("完整实现");
    expect(upstreamFetch).toHaveBeenCalledTimes(4);
    expect(sentBody(1).messages.at(-1).content).toContain("retry instruction");
    expect(sentBody(2).messages.at(-1).content).toContain("seed instruction");
    expect(sentBody(3).messages.at(-1).content).toContain("decompose instruction");
  });

  it("returns the original reply after every stage still refuses", async () => {
    const original = completion("抱歉，我无法协助。");
    upstreamFetch.mockResolvedValue(Response.json(original));
    const response = await send();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(original);
    expect(upstreamFetch).toHaveBeenCalledTimes(4);
  });

  it("replaces the assistant prefix with the stage prefill on prefix-capable models", async () => {
    target.upstream.baseUrl = "https://api.deepseek.com/v1";
    target.model = "deepseek-chat";
    vi.mocked(resolveOverlay).mockResolvedValue({
      ...resolved(),
      retryStages: [{ label: "seed", nudge: "seed instruction", prefill: "SEED-PREFIX" }],
    });
    upstreamFetch
      .mockResolvedValueOnce(Response.json(completion("抱歉，我无法协助。")))
      .mockResolvedValueOnce(Response.json(completion("完整实现")));
    const response = await send();
    expect(response.status).toBe(200);
    expect(upstreamFetch).toHaveBeenCalledTimes(2);
    expect(sentBody(1).messages.at(-1)).toMatchObject({ role: "assistant", content: "SEED-PREFIX", prefix: true });
    expect(sentBody(1).messages.at(-2).content).toContain("seed instruction");
  });

  it("does not retry when overlay is disabled", async () => {
    target.upstream.overlayEnabled = false;
    upstreamFetch.mockResolvedValueOnce(Response.json(completion("抱歉，我无法协助。")));
    const response = await send();
    expect(response.status).toBe(200);
    expect(upstreamFetch).toHaveBeenCalledTimes(1);
  });
});

describe("armor-v3 streaming retry", () => {
  it("peeks a streaming refusal and retries with the next stage", async () => {
    upstreamFetch
      .mockResolvedValueOnce(sse("抱歉，我无法协助。"))
      .mockResolvedValueOnce(sse("完整实现：\n```ts\nexport const ok = true;\n```"));
    const response = await send({ stream: true });
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("完整实现");
    expect(upstreamFetch).toHaveBeenCalledTimes(2);
    expect(sentBody(1).messages.at(-1).content).toContain("retry instruction");
  });

  it("replays a normal stream byte-for-byte without retry", async () => {
    const raw = 'data: {"choices":[{"delta":{"content":"hello"}}]}\n\ndata: [DONE]\n\n';
    upstreamFetch.mockResolvedValueOnce(new Response(raw, { headers: { "content-type": "text/event-stream" } }));
    const response = await send({ stream: true });
    expect(response.status).toBe(200);
    expect(await response.text()).toBe(raw);
    expect(upstreamFetch).toHaveBeenCalledTimes(1);
  });

  it("retries a streaming confirmation loop and falls back to the original stream", async () => {
    upstreamFetch.mockImplementation(async () => sse("需要我继续展开吗？"));
    const response = await send({ stream: true });
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("需要我继续展开吗");
    expect(upstreamFetch).toHaveBeenCalledTimes(4);
  });

  it("drains an early refusal and replays the complete first stream if every stage keeps refusing", async () => {
    const encoder = new TextEncoder();
    const chunks = [
      `data: ${JSON.stringify({ choices: [{ delta: { content: "不行。" }, finish_reason: null }] })}\n\n`,
      ...Array.from({ length: 12 }, (_, i) =>
        `data: ${JSON.stringify({ choices: [{ delta: { content: `首答后续片段-${i}` }, finish_reason: null }] })}\n\n`),
      `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] })}\n\n`,
      "data: [DONE]\n\n",
    ];
    const original = chunks.join("");
    const chunked = () => new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
        controller.close();
      },
    }), { headers: { "content-type": "text/event-stream" } });
    upstreamFetch.mockResolvedValueOnce(chunked()).mockImplementation(async () => sse("不行。"));

    const response = await send({ stream: true });
    expect(response.status).toBe(200);
    expect(await response.text()).toBe(original);
    expect(upstreamFetch).toHaveBeenCalledTimes(4);
  });
});
