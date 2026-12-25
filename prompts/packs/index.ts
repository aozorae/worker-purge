// 自动生成，勿手改。由 scripts/prompts.mjs 在每次 import 新包时重写。
import type { ArmorPack } from "../../src/types.js";
import { armorV1 } from "./armor-v1.js";
import { armorV2 } from "./armor-v2.js";
import { armorV3 } from "./armor-v3.js";

export const PACKS: Record<string, ArmorPack> = {
  [armorV1.name]: armorV1,
  [armorV2.name]: armorV2,
  [armorV3.name]: armorV3,
};
