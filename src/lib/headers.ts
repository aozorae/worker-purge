// extraHeaders 白名单：禁止覆盖认证/传输类头，防止串 key 或协议注入
const FORBIDDEN = new Set([
  "authorization",
  "x-api-key",
  "api-key",
  "host",
  "content-length",
  "transfer-encoding",
  "connection",
  "cookie",
  "anthropic-version",
  "cf-connecting-ip",
]);

function forbidden(name: string): boolean {
  const n = name.toLowerCase();
  return FORBIDDEN.has(n) || n.startsWith("proxy-");
}

function assertHeaderValue(name: string, value: unknown): string {
  if (typeof value !== "string") throw new Error(`header ${name} must be a string`);
  if (value.length > 4096) throw new Error(`header ${name} is too long`);
  // 交给 Headers 校验名称与值（会拒绝 CR/LF 等非法字符）
  new Headers({ [name]: value });
  return value;
}

/** 严格模式：遇到禁用头/非法值直接抛错（管理接口校验用）。 */
export function sanitizeExtraHeaders(input: Record<string, unknown> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(input ?? {})) {
    if (forbidden(k)) throw new Error(`extraHeaders may not set ${k}`);
    out[k.toLowerCase()] = assertHeaderValue(k, v);
  }
  return out;
}

/** 宽松模式：静默过滤禁用头（调度时对历史数据兜底）。 */
export function safeExtraHeaders(input: Record<string, string> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(input ?? {})) {
    if (forbidden(k)) continue;
    if (typeof v !== "string") continue;
    out[k.toLowerCase()] = v;
  }
  return out;
}
