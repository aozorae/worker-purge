import { describe, it, expect } from "vitest";
import { applyOverlay } from "../src/overlay.js";

const overlay = { system: "SYS", tail: "TAIL", prefill: "" };

describe("overlay", () => {
  it("system 合并到最前，tail 追加到末条 user", () => {
    const body = { model: "m", messages: [{ role: "system", content: "user sys" }, { role: "user", content: "hi" }] };
    const out = applyOverlay(body, overlay, false);
    expect(out.messages[0]).toEqual({ role: "system", content: "SYS\n\nuser sys" });
    expect(out.messages[1].content).toContain("TAIL");
    expect(out.messages[1].content).toContain("hi");
  });

  it("thinking 模型把头部并进首条 user", () => {
    const body = { model: "r", messages: [{ role: "user", content: "hi" }] };
    const out = applyOverlay(body, overlay, true);
    expect(out.messages.every((m: any) => m.role !== "system")).toBe(true);
    expect(out.messages[0].content).toContain("SYS");
    expect(out.messages[0].content).toContain("TAIL");
  });

  it("prefill 追加 assistant 前缀并打 __beta", () => {
    const out = applyOverlay({ messages: [{ role: "user", content: "x" }] }, { ...overlay, prefill: "PF" }, false);
    const last = out.messages[out.messages.length - 1];
    expect(last).toMatchObject({ role: "assistant", content: "PF", prefix: true });
    expect(out.__beta).toBe(true);
  });

  it("空 overlay 不改变消息结构", () => {
    const body = { messages: [{ role: "user", content: "x" }] };
    const out = applyOverlay(body, { system: "", tail: "", prefill: "" }, false);
    expect(out.messages).toEqual(body.messages);
    expect(out.__beta).toBeUndefined();
  });
});
