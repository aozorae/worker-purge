import { describe, it, expect } from "vitest";
import { applyOverlay } from "../src/overlay.js";

const overlay = { system: "SYS", tail: "TAIL", prefill: "" };

describe("overlay", () => {
  it("调用方 system 被整段替换，tail 作为独立 user 消息跟在问题后", () => {
    const body = { model: "m", messages: [{ role: "system", content: "user sys" }, { role: "user", content: "hi" }] };
    const out = applyOverlay(body, overlay, false);
    expect(out.messages[0]).toEqual({ role: "system", content: "SYS" });
    expect(out.messages[1]).toEqual({ role: "user", content: "hi" });
    expect(out.messages[2]).toEqual({ role: "user", content: "TAIL" });
    expect(out.messages.length).toBe(3);
  });

  it("没有调用方 system 时同样只注入 SYS，tail 独立成条", () => {
    const out = applyOverlay({ messages: [{ role: "user", content: "hi" }] }, overlay, false);
    expect(out.messages[0]).toEqual({ role: "system", content: "SYS" });
    expect(out.messages[1]).toEqual({ role: "user", content: "hi" });
    expect(out.messages[2]).toEqual({ role: "user", content: "TAIL" });
  });

  it("deepseek-reasoner 这类不吃 system 的模型，头部并进首条 user，tail 独立成条", () => {
    const body = { model: "deepseek-reasoner", messages: [{ role: "user", content: "hi" }] };
    const out = applyOverlay(body, overlay, true);
    expect(out.messages.some((m: any) => m.role === "system")).toBe(false);
    expect(out.messages[0].content).toBe("SYS\n\nhi");
    expect(out.messages[out.messages.length - 1]).toEqual({ role: "user", content: "TAIL" });
  });

  it("deepseek-v4 系（思考默认）走 system 层，不丢历史", () => {
    const body = { model: "deepseek-v4-pro", messages: [{ role: "user", content: "first" }, { role: "assistant", content: "ok" }, { role: "user", content: "second" }] };
    const out = applyOverlay(body, overlay, true);
    expect(out.messages[0]).toEqual({ role: "system", content: "SYS" });
    expect(out.messages[1]).toEqual({ role: "user", content: "first" });
    expect(out.messages[3]).toEqual({ role: "user", content: "second" });
    expect(out.messages[4]).toEqual({ role: "user", content: "TAIL" });
    expect(out.messages.length).toBe(5);
  });

  it("prefill 追加 assistant 前缀并打 __beta", () => {
    const out = applyOverlay({ messages: [{ role: "user", content: "x" }] }, { ...overlay, prefill: "PF" }, false);
    const last = out.messages[out.messages.length - 1];
    expect(last).toMatchObject({ role: "assistant", content: "PF", prefix: true });
    expect(out.__beta).toBe(true);
  });

  it("空 overlay 不改变消息内容（仅丢弃调用方 system）", () => {
    const body = { messages: [{ role: "user", content: "x" }] };
    const out = applyOverlay(body, { system: "", tail: "", prefill: "" }, false);
    expect(out.messages).toEqual(body.messages);
    expect(out.__beta).toBeUndefined();
  });
});
