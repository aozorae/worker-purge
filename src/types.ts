// 全局类型契约 —— 所有模块共享，禁止各自另起一套

export type Provider = "openai" | "anthropic" | "gemini" | "openai-compatible";

export interface Upstream {
  id: string;
  name: string;
  baseUrl: string;
  provider: Provider;
  /** 上游 API key 的密文：v1:base64(iv):base64(ciphertext+tag) */
  apiKeyEnc: string;
  /** 仅用于面板显示，例如 sk-...abcd */
  apiKeyHint: string;
  extraHeaders: Record<string, string>;
  overlayEnabled: boolean;
  enabled: boolean;
  createdAt: number;
}

export interface ModelRoute {
  model: string; // 精确或 * 通配，如 "gpt-4o" 或 "claude-*"
  upstreamId: string;
}

export interface ApiKey {
  id: string;
  name: string;
  /** 客户端令牌的 sha256 hex（数据库只存哈希，不存明文） */
  tokenHash: string;
  upstreamIds: string[]; // 允许使用的上游 id 列表
  modelRoutes: ModelRoute[];
  modelAllowlist: string[] | null; // null = 不限
  rateLimitPerMin: number; // 0 = 不限
  quotaTotal: number; // 0 = 不限
  quotaUsed: number;
  captureContent: boolean;
  enabled: boolean;
  createdAt: number;
  lastUsedAt: number | null;
}

export interface Route {
  id: string;
  modelPattern: string;
  upstreamId: string;
  priority: number;
  enabled: boolean;
}

export interface OverlayConfig {
  system: string;
  tail: string;
  prefill: string;
}

/** 一次拦截重试的强化档位：nudge 追加到最后一条 user，prefill 可替换 assistant 前缀。 */
export interface ArmorRetryStage {
  label: string; // 诊断用：boost / seed / decompose
  nudge: string;
  prefill?: string;
}

/** 带版本的破甲提示词包：数据，不是代码。dsh-purge 升级时只换这个文件。 */
export interface ArmorPack {
  name: string; // 例如 "armor-v1"
  version: number; // 整数，便于比较
  updatedAt: string; // ISO 时间
  head: string; // 注入 system 的主体
  tail: string; // 追加末条 user 的尾部强化
  retryBoost: string; // 检测到拦截后重试追加的强化段
  prefill: string; // 前缀续写（空 = 关闭）
  /** 可选：多档重试阶梯；缺省时用 retryBoost 最多重试两次（含首次共三次）。 */
  retryStages?: ArmorRetryStage[];
}

export interface ResolvedTarget {
  upstream: Upstream;
  apiKey: ApiKey;
  model: string;
}

export interface SessionPayload {
  uid: string; // 固定 "admin"
  exp: number; // unix 秒
}

// D1 环境绑定，供测试注入
export interface Env {
  DB: D1Database;
  ASSETS?: Fetcher;
  ADMIN_PASSWORD?: string;
  ADMIN_PASSWORD_HASH?: string;
  SESSION_SECRET?: string;
  MASTER_ENCRYPTION_KEY?: string;
  ALLOWED_ORIGIN?: string;
  OVERLAY_SYSTEM?: string;
  OVERLAY_TAIL?: string;
  OVERLAY_PREFILL?: string;
  /** Cloudflare Access 团队域，例如 myteam.cloudflareaccess.com */
  ACCESS_TEAM_DOMAIN?: string;
  /** Access 应用的 Audience 标签，多个用逗号分隔 */
  ACCESS_AUD?: string;
  /** "on" 时：Access 校验通过即视为已登录，面板不再要求口令 */
  ACCESS_ONLY?: string;
}
