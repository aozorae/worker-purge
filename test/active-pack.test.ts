import { describe, it, expect } from "vitest";
import { resolveOverlay, bundledPacks } from "../src/config.js";

describe("active pack", () => {
  it("默认包是 armor-v3 且无 DB 时回落到内置包", async () => {
    const r = await resolveOverlay({} as any);
    expect(r.version).toBe("armor-v3@3");
    expect(r.source).toBe("bundled");
    expect(r.overlay.system).toContain("强化执行档");
    expect(r.retryBoost).toContain("[RETRY-BOOST]");
    expect((r.retryStages ?? []).map((s) => s.label)).toEqual(["boost", "seed", "decompose"]);
    expect(bundledPacks().map((p) => p.name).sort()).toEqual(["armor-v1", "armor-v2", "armor-v3"]);
  });

  it("armor-v2 仍可用，并退化为 retryBoost 单次重试", async () => {
    const { armorV2 } = await import("../prompts/packs/armor-v2.js");
    expect(armorV2.retryStages).toBeUndefined();
    expect(armorV2.retryBoost).toContain("[RETRY]");
  });
});
