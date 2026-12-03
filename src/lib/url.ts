// 上游 URL 校验：仅 https、禁凭据、禁自定义端口、拦内网/环回/链路本地目标（SSRF 防护）
const PRIVATE_V4 = [
  /^10\./,
  /^127\./,
  /^169\.254\./,
  /^0\./,
  /^192\.168\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
];
const BLOCKED_SUFFIX = [".local", ".internal", ".localhost", ".home.arpa"];

function isPrivateIp(host: string): boolean {
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return PRIVATE_V4.some((re) => re.test(host));
  // IPv6 字面量保守拦截（含 ::1 / fc00:: / fe80::）
  if (host.startsWith("[")) return true;
  return false;
}

export function validateUpstreamUrl(raw: string): string {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new Error("invalid upstream URL");
  }
  if (u.protocol !== "https:") throw new Error("upstream must use https");
  if (u.username || u.password) throw new Error("URL credentials are not allowed");
  if (u.port && u.port !== "443") throw new Error("custom upstream port is not allowed");
  const host = u.hostname.toLowerCase();
  if (host === "localhost" || host === "::1") throw new Error("localhost is not allowed");
  if (BLOCKED_SUFFIX.some((s) => host.endsWith(s))) throw new Error("internal host is not allowed");
  if (isPrivateIp(host)) throw new Error("private IP is not allowed");
  u.search = "";
  u.hash = "";
  return u.toString().replace(/\/+$/, "");
}
