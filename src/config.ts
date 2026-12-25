// 分层配置解析：逐字段优先级 env > DB > 内置包；DB 读取失败时用「最后一次成功值」兜底，避免静默回退到旧策略。
import type { ArmorPack, ArmorRetryStage, Env, OverlayConfig } from "./types.js";
import { PACKS } from "../prompts/packs/index.js";
import { ACTIVE_PACK } from "../prompts/active.js";

export interface ResolvedOverlay {
  overlay: OverlayConfig;
  retryBoost: string;
  /** 多档重试阶梯；缺省时由 dispatch 退化为 retryBoost 单次重试。 */
  retryStages?: ArmorRetryStage[];
  version: string;
  source: "env" | "db" | "bundled" | "db-cached";
}

// 面板 settings 表使用的键（与 repo/settings.ts 保持一致）
export const SETTING_KEYS = {
  system: "overlay_system",
  tail: "overlay_tail",
  prefill: "overlay_prefill",
} as const;

function activePack(): ArmorPack {
  return PACKS[ACTIVE_PACK] ?? Object.values(PACKS)[0]!;
}

export function bundledPacks(): { name: string; version: number; updatedAt: string }[] {
  return Object.values(PACKS).map((p) => ({ name: p.name, version: p.version, updatedAt: p.updatedAt }));
}

// 最后一次成功从 D1 读到的 overlay（模块级，isolate 内复用）
let lastGoodDb: OverlayConfig | undefined;

async function readDbOverlay(env: Env): Promise<OverlayConfig | undefined> {
  if (!env.DB) return undefined;
  const rows = await env.DB.prepare(`SELECT key, value FROM settings WHERE key IN (?, ?, ?)`)
    .bind(SETTING_KEYS.system, SETTING_KEYS.tail, SETTING_KEYS.prefill)
    .all();
  const map: Record<string, string> = {};
  for (const r of rows.results as { key: string; value: string }[]) map[r.key] = r.value;
  const sys = map[SETTING_KEYS.system];
  const tail = map[SETTING_KEYS.tail];
  const pre = map[SETTING_KEYS.prefill];
  if (sys === undefined && tail === undefined && pre === undefined) return undefined;
  return { system: sys ?? "", tail: tail ?? "", prefill: pre ?? "" };
}

/** 单字段取值：env 显式存在（含空串=关闭）优先；否则 DB 非空值；否则内置包。 */
function pick(envVal: string | undefined, dbVal: string | undefined, bundled: string): string {
  if (typeof envVal === "string") return envVal.trim();
  if (typeof dbVal === "string" && dbVal.trim() !== "") return dbVal;
  return bundled;
}

export async function resolveOverlay(env: Env): Promise<ResolvedOverlay> {
  const pack = activePack();
  const hasEnv =
    env.OVERLAY_SYSTEM !== undefined || env.OVERLAY_TAIL !== undefined || env.OVERLAY_PREFILL !== undefined;

  let dbOverlay: OverlayConfig | undefined;
  let source: ResolvedOverlay["source"] = "bundled";
  if (env.DB) {
    try {
      dbOverlay = await readDbOverlay(env);
      if (dbOverlay) {
        lastGoodDb = dbOverlay;
        source = "db";
      }
    } catch {
      // 读取失败：用最后一次成功值兜底，绝不静默回退到内置旧策略
      dbOverlay = lastGoodDb;
      source = lastGoodDb ? "db-cached" : "bundled";
    }
  }
  if (hasEnv) source = "env";

  const overlay: OverlayConfig = {
    system: pick(env.OVERLAY_SYSTEM, dbOverlay?.system, pack.head),
    tail: pick(env.OVERLAY_TAIL, dbOverlay?.tail, pack.tail),
    prefill: pick(env.OVERLAY_PREFILL, dbOverlay?.prefill, pack.prefill),
  };

  // 多档重试阶梯由提示词包声明；老包没有 retryStages 时退化为 retryBoost 单次重试。
  const retryStages: ArmorRetryStage[] =
    pack.retryStages?.length
      ? pack.retryStages
      : pack.retryBoost
        ? [{ label: "boost", nudge: pack.retryBoost }]
        : [];

  return { overlay, retryBoost: pack.retryBoost, retryStages, version: `${pack.name}@${pack.version}`, source };
}
