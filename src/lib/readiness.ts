import type { Env } from "../types.js";
import { accessConfigured } from "./access.js";
import { migrate } from "./db.js";

export interface ReadinessIssue {
  field: string;
  code: "missing" | "too_short" | "invalid" | "placeholder" | "duplicate" | "unavailable";
  message: string;
}

export interface Readiness {
  ok: boolean;
  checks: { configuration: boolean; database: boolean };
  issues: ReadinessIssue[];
}

const bytes = (value: string) => new TextEncoder().encode(value).byteLength;
const placeholder = /^(?:change[-_ ]?me|replace[-_ ]?me|your[-_ ](?:password|secret|key)(?:[-_ ]here)?|<[^>]+>)$/i;

/** 只返回固定说明和字段名称，绝不返回密码、密钥、数据库错误原文。 */
export function configurationIssues(env: Env): ReadinessIssue[] {
  const issues: ReadinessIssue[] = [];
  const accessOnly = env.ACCESS_ONLY === "on" && accessConfigured(env);
  const team = !!env.ACCESS_TEAM_DOMAIN?.trim();
  const audience = !!env.ACCESS_AUD?.trim();
  if (team !== audience) {
    issues.push({ field: team ? "ACCESS_AUD" : "ACCESS_TEAM_DOMAIN", code: "missing", message: "Cloudflare Access 需要同时填写团队域名和应用 Audience。" });
  }
  if (env.ACCESS_ONLY === "on" && !accessOnly) {
    issues.push({ field: "ACCESS_ONLY", code: "invalid", message: "启用仅 Access 登录前，请完整配置 ACCESS_TEAM_DOMAIN 和 ACCESS_AUD。" });
  }
  if (!accessOnly) {
    if (env.ADMIN_PASSWORD_HASH) {
      if (!/^pbkdf2_sha256\$100000\$[^$]+\$[a-f0-9]{64}$/.test(env.ADMIN_PASSWORD_HASH)) {
        issues.push({ field: "ADMIN_PASSWORD_HASH", code: "invalid", message: "管理员密码哈希格式不正确；可移除此项并设置 ADMIN_PASSWORD。" });
      }
    } else if (!env.ADMIN_PASSWORD?.trim()) {
      issues.push({ field: "ADMIN_PASSWORD", code: "missing", message: "请在 Worker 的 Variables and Secrets 中设置非空的管理员密码。" });
    } else if (placeholder.test(env.ADMIN_PASSWORD.trim())) {
      issues.push({ field: "ADMIN_PASSWORD", code: "placeholder", message: "请将示例管理员密码替换为你自己的密码。" });
    } else if (bytes(env.ADMIN_PASSWORD) > 1024) {
      issues.push({ field: "ADMIN_PASSWORD", code: "invalid", message: "管理员密码不能超过 1024 字节。" });
    }
  }
  const requiredSecrets: ("SESSION_SECRET" | "MASTER_ENCRYPTION_KEY")[] = accessOnly
    ? ["MASTER_ENCRYPTION_KEY"]
    : ["SESSION_SECRET", "MASTER_ENCRYPTION_KEY"];
  for (const field of requiredSecrets) {
    const value = env[field];
    if (!value?.trim()) {
      issues.push({ field, code: "missing", message: `请在 Worker 的 Variables and Secrets 中设置 ${field}。` });
    } else if (placeholder.test(value.trim())) {
      issues.push({ field, code: "placeholder", message: `${field} 仍是示例值，请生成独立的随机密钥。` });
    } else if (bytes(value) < 32) {
      issues.push({ field, code: "too_short", message: `${field} 至少需要 32 字节，建议使用生成器生成的 64 位十六进制随机值。` });
    }
  }
  if (env.SESSION_SECRET && env.SESSION_SECRET === env.MASTER_ENCRYPTION_KEY) {
    issues.push({ field: "MASTER_ENCRYPTION_KEY", code: "duplicate", message: "会话密钥和加密主密钥应使用两组独立的随机值。已有数据的加密主密钥不能直接更换。" });
  }
  if (!env.ASSETS || typeof env.ASSETS.fetch !== "function") {
    issues.push({ field: "ASSETS", code: "missing", message: "管理面板静态资源绑定缺失，请使用仓库的完整 Wrangler 配置重新部署。" });
  }
  return issues;
}

export async function checkReadiness(env: Env): Promise<Readiness> {
  const issues = configurationIssues(env);
  const configuration = issues.length === 0;
  let database = false;
  if (!env.DB || typeof env.DB.prepare !== "function" || typeof env.DB.batch !== "function") {
    issues.push({ field: "DB", code: "missing", message: "D1 数据库绑定缺失，请确认名为 DB 的绑定已创建。" });
  } else {
    try {
      await migrate(env);
      // 初始化结果会缓存，但每次就绪检查仍验证 D1 当前可访问。
      const row = await env.DB.prepare("SELECT 1 AS ready").first<{ ready: number }>();
      if (row?.ready !== 1) throw new Error("DB readiness query failed");
      database = true;
    } catch {
      issues.push({ field: "DB", code: "unavailable", message: "数据库初始化或连接失败，请检查 D1 绑定并重试。" });
    }
  }
  return { ok: configuration && database, checks: { configuration, database }, issues };
}
