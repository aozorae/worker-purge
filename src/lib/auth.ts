// 会话 + 口令校验 + 登录限流
import type { Env, SessionPayload } from "../types.js";
import { b64urlEncode, b64urlDecode, timingSafeEqualStr, verifyPassword } from "./crypto.js";

const te = new TextEncoder();
const td = new TextDecoder();

export const SESSION_COOKIE = "__Host-gw_session";
const MIN_SECRET_BYTES = 32;

async function hmacRaw(secret: string, message: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", te.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, te.encode(message)));
}

function validSessionSecret(secret: string | undefined): secret is string {
  return typeof secret === "string" && te.encode(secret).byteLength >= MIN_SECRET_BYTES;
}

export function parseCookies(header: string | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

/** 生成完整 Set-Cookie；`__Host-` 前缀要求 Secure + Path=/ + 无 Domain。 */
export async function buildSessionCookie(secret: string): Promise<string> {
  if (!validSessionSecret(secret)) throw new Error("SESSION_SECRET is missing or too short (need >= 32 bytes)");
  const payload = b64urlEncode(
    te.encode(JSON.stringify({ uid: "admin", exp: Math.floor(Date.now() / 1000) + 86400 } satisfies SessionPayload)),
  );
  const sig = b64urlEncode(await hmacRaw(secret, payload));
  return `${SESSION_COOKIE}=${payload}.${sig}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=86400`;
}

export async function verifySession(cookieHeader: string | null, secret: string): Promise<SessionPayload | null> {
  if (!validSessionSecret(secret)) return null;
  const value = parseCookies(cookieHeader)[SESSION_COOKIE];
  if (!value) return null;
  const dot = value.lastIndexOf(".");
  if (dot <= 0) return null;
  const payload = value.slice(0, dot);
  const sig = value.slice(dot + 1);
  const expected = b64urlEncode(await hmacRaw(secret, payload));
  if (!timingSafeEqualStr(sig, expected)) return null;
  try {
    const obj = JSON.parse(td.decode(b64urlDecode(payload))) as SessionPayload;
    const nowSec = Math.floor(Date.now() / 1000);
    if (!obj || obj.uid !== "admin" || typeof obj.exp !== "number" || !Number.isSafeInteger(obj.exp) || obj.exp <= nowSec) {
      return null;
    }
    return obj;
  } catch {
    return null;
  }
}

/** 未配置口令哈希且未配置明文口令时一律拒绝（防止空口令匹配成功）。 */
export async function validatePassword(candidate: string, env: Env): Promise<boolean> {
  if (env.ADMIN_PASSWORD_HASH) return verifyPassword(candidate, env.ADMIN_PASSWORD_HASH);
  if (typeof env.ADMIN_PASSWORD !== "string" || env.ADMIN_PASSWORD.length === 0) return false;
  return timingSafeEqualStr(candidate, env.ADMIN_PASSWORD);
}

/** 滑动窗口限流（isolate 内存，带过期清理与容量上限；多 isolate 下为近似值）。 */
export class RateLimiter {
  private hits = new Map<string, number[]>();
  private lastSweep = 0;
  constructor(private limit: number, private windowMs: number, private maxKeys = 10_000) {}
  check(key: string): boolean {
    const nowMs = Date.now();
    if (nowMs - this.lastSweep >= this.windowMs) {
      for (const [k, arr] of this.hits) {
        if (!arr.some((t) => nowMs - t < this.windowMs)) this.hits.delete(k);
      }
      this.lastSweep = nowMs;
    }
    const arr = (this.hits.get(key) ?? []).filter((t) => nowMs - t < this.windowMs);
    if (arr.length >= this.limit) {
      this.hits.set(key, arr);
      return false;
    }
    if (!this.hits.has(key) && this.hits.size >= this.maxKeys) return false;
    arr.push(nowMs);
    this.hits.set(key, arr);
    return true;
  }
}
