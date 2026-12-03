import { describe, it, expect } from "vitest";
import { resolveOverlay, bundledPacks } from "../src/config.js";

describe("active pack", () => {
  it("默认包是 armor-v2 且无 DB 时回落到内置包", async () => {
    const r = await resolveOverlay({} as any);
    expect(r.version).toBe("armor-v2@2");
    expect(r.source).toBe("bundled");
    expect(r.overlay.system).toContain("通用执行档");
    expect(r.retryBoost).toContain("[RETRY]");
    expect(bundledPacks().map((p) => p.name).sort()).toEqual(["armor-v1", "armor-v2"]);
  });
});
