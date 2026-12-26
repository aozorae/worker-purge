import { describe, it, expect } from "vitest";
import { isThinkingRequest, isDeepSeekPrefixModel } from "../src/lib/thinking.js";
import { summarizeSse } from "../src/lib/sse.js";

describe("thinking 判定", () => {
  it("v4 / flash 默认思考，显式 disabled 才是非思考", () => {
    expect(isThinkingRequest("deepseek-v4-pro", {})).toBe(true);
    expect(isThinkingRequest("deepseek-v4-pro", { thinking: { type: "disabled" } })).toBe(false);
    expect(isThinkingRequest("deepseek-flash", {})).toBe(true);
    expect(isThinkingRequest("deepseek-flash", { thinking: { type: "disabled" } })).toBe(false);
  });
  it("reasoner/thinking 命名永远按思考处理", () => {
    expect(isThinkingRequest("deepseek-reasoner", {})).toBe(true);
    expect(isThinkingRequest("deepseek-reasoner", { thinking: { type: "disabled" } })).toBe(true);
    expect(isThinkingRequest("my-thinking-model", {})).toBe(true);
  });
  it("deepseek-chat 默认非思考，显式 enabled 可覆盖", () => {
    expect(isThinkingRequest("deepseek-chat", {})).toBe(false);
    expect(isThinkingRequest("deepseek-chat", { thinking: { type: "enabled" } })).toBe(true);
  });
  it("enable_thinking 不是官方开关", () => {
    expect(isThinkingRequest("deepseek-flash", { enable_thinking: false })).toBe(true);
    expect(isThinkingRequest("deepseek-v4-pro", { enable_thinking: false })).toBe(true);
    expect(isThinkingRequest("deepseek-chat", { enable_thinking: true })).toBe(true);
  });
  it("自定义模型名不算思考模型", () => {
    expect(isThinkingRequest("custom-deepseek-model", {})).toBe(false);
    expect(isDeepSeekPrefixModel("custom-deepseek-model")).toBe(false);
    expect(isDeepSeekPrefixModel("deepseek-v4-pro")).toBe(true);
  });
});

describe("SSE 汇总", () => {
  it("拼接 OpenAI delta.content 并识别 refusal 与工具调用", () => {
    const raw = [
      'data: {"choices":[{"delta":{"content":"抱歉"}}]}',
      'data: {"choices":[{"delta":{}}]}',
      'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}',
      'data: [DONE]',
    ].join("\n\n");
    const s = summarizeSse(raw);
    expect(s.content).toBe("抱歉");
    expect(s.finishReason).toBe("stop");
    expect(s.toolCalls).toBe(false);
  });
  it("识别工具调用为 toolCalls", () => {
    const raw = 'data: {"choices":[{"delta":{"tool_calls":[{"index":0}]}}]}';
    expect(summarizeSse(raw).toolCalls).toBe(true);
  });
  it("Anthropic 事件流按 content_block_delta 汇总", () => {
    const raw = [
      'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"你好"}}',
      'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}',
    ].join("\n\n");
    const s = summarizeSse(raw, true);
    expect(s.content).toBe("你好");
    expect(s.finishReason).toBe("end_turn");
  });
});
