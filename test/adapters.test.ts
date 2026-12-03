import { describe, it, expect } from "vitest";
import { buildOpenAIUpstream, normalizeBaseUrl, supportsPrefixCompletion } from "../src/adapters/openai.js";
import type { Upstream } from "../src/types.js";
import { openAIToAnthropic, inboundAnthropicToOpenAI, anthropicRespToOpenAI } from "../src/adapters/anthropic.js";

describe("adapters", () => {
  it("normalizeBaseUrl beta 切换", () => {
    expect(normalizeBaseUrl("https://api.deepseek.com/v1", true)).toBe("https://api.deepseek.com/beta");
    expect(normalizeBaseUrl("https://api.deepseek.com/v1", false)).toBe("https://api.deepseek.com/v1");
    expect(normalizeBaseUrl("https://x.com/v1/", false)).toBe("https://x.com/v1");
    expect(normalizeBaseUrl("https://api.openai.com/v1", true)).toBe("https://api.openai.com/v1");
    expect(normalizeBaseUrl("https://api.deepseek.com/beta", true)).toBe("https://api.deepseek.com/beta");
    expect(normalizeBaseUrl("https://api.deepseek.com/v1/chat/completions", true)).toBe("https://api.deepseek.com/beta/chat/completions");
  });

  it("only enables prefix completion on the official supported endpoint and non-thinking mode", () => {
    const upstream = { provider: "openai-compatible", baseUrl: "https://api.deepseek.com/v1" } as Upstream;
    expect(supportsPrefixCompletion(upstream, { model: "deepseek-chat" })).toBe(true);
    expect(supportsPrefixCompletion(upstream, { model: "deepseek-reasoner" })).toBe(false);
    expect(supportsPrefixCompletion(upstream, { model: "deepseek-reasoner", thinking: { type: "disabled" } })).toBe(false);
    expect(supportsPrefixCompletion(upstream, { model: "deepseek-flash" })).toBe(false);
    expect(supportsPrefixCompletion(upstream, { model: "deepseek-flash", thinking: { type: "disabled" } })).toBe(true);
    // This is not DeepSeek's documented toggle; it must not opt a thinking-default model into prefix.
    expect(supportsPrefixCompletion(upstream, { model: "deepseek-flash", enable_thinking: false })).toBe(false);
    expect(supportsPrefixCompletion(upstream, { model: "custom-deepseek-model" })).toBe(false);
    expect(supportsPrefixCompletion(upstream, { model: "deepseek-chat", thinking: { type: "enabled" } })).toBe(false);
    expect(supportsPrefixCompletion({ ...upstream, baseUrl: "https://api.deepseek.com.example.com/v1" }, { model: "deepseek-chat" })).toBe(false);
    expect(supportsPrefixCompletion({ ...upstream, provider: "anthropic" }, { model: "deepseek-chat" })).toBe(false);
    expect(supportsPrefixCompletion({ ...upstream, baseUrl: "https://generic.example.com/v1" }, { model: "deepseek-flash", thinking: { type: "disabled" } })).toBe(false);
  });

  it("generic OpenAI requests never receive internal beta flags or unsupported prefix properties", () => {
    const upstream = { provider: "openai", baseUrl: "https://api.openai.com/v1", extraHeaders: {} } as Upstream;
    const body = { model: "fixture", __beta: true, messages: [{ role: "assistant", content: "prefix", prefix: true }] };
    const result = buildOpenAIUpstream(body, upstream, "test-key");
    expect(result.url).toBe("https://api.openai.com/v1/chat/completions");
    expect(result.body.__beta).toBeUndefined();
    expect(result.body.messages[0].prefix).toBeUndefined();
    expect(body.messages[0]?.prefix).toBe(true);
  });

  it("openAIToAnthropic 拆 system", () => {
    const a = openAIToAnthropic({ model: "c", messages: [{ role: "system", content: "s" }, { role: "user", content: "u" }], max_tokens: 100 });
    expect(a.system).toBe("s");
    expect(a.messages).toEqual([{ role: "user", content: "u" }]);
    expect(a.max_tokens).toBe(100);
  });

  it("inboundAnthropicToOpenAI 合并文本", () => {
    const o = inboundAnthropicToOpenAI({ system: "s", messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }] });
    expect(o.messages[0]).toEqual({ role: "system", content: "s" });
    expect(o.messages[1]).toEqual({ role: "user", content: "hi" });
  });

  it("anthropicRespToOpenAI 映射", () => {
    const o = anthropicRespToOpenAI({ content: [{ type: "text", text: "ok" }], usage: { input_tokens: 3, output_tokens: 4 }, stop_reason: "end_turn" }, "m");
    expect(o.choices[0].message.content).toBe("ok");
    expect(o.choices[0].finish_reason).toBe("stop");
    expect(o.usage.total_tokens).toBe(7);
  });
});
