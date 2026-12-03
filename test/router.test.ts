import { describe, it, expect } from "vitest";
import { matchPattern } from "../src/router.js";

describe("matchPattern", () => {
  it("精确匹配", () => expect(matchPattern("deepseek-chat", "deepseek-chat")).toBe(true));
  it("前缀通配", () => expect(matchPattern("claude-*", "claude-3-5-sonnet")).toBe(true));
  it("全通配", () => expect(matchPattern("*", "anything")).toBe(true));
  it("不匹配", () => expect(matchPattern("a", "b")).toBe(false));
  it("前缀通配不越界", () => expect(matchPattern("gpt-4*", "gpt-3")).toBe(false));
});
