// Cloudflare Access JWT 校验（RS256 + JWKS 缓存）
// 作用：即使有人绕过边缘 Access、直接打 *.workers.dev，Worker 仍会拒绝没有合法 JWT 的面板/API 请求。
import type { Env } from "../types.js";
import { b64urlDecode } from "./crypto.js";

export interface AccessResult {
  ok: boolean;
  email?: string;
  reason?: string;
}

interface JwksCache {
  fetchedAt: number;
  keys: Map<string, JsonWebKey>;
}

const JWKS_TTL_MS = 3_600_000;
let jwksCache: JwksCache | undefined;

export function accessConfigured(env: Env): boolean {
  return (
    typeof env.ACCESS_TEAM_DOMAIN === "string" &&
    env.ACCESS_TEAM_DOMAIN.trim() !== "" &&
    typeof env.ACCESS_AUD === "string" &&
    env.ACCESS_AUD.trim() !== ""
  );
}

function audienceList(env: Env): string[] {
  return (env.ACCESS_AUD ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

async function loadJwks(teamDomain: string): Promise<Map<string, JsonWebKey>> {
  const now = Date.now();
  if (jwksCache && now - jwksCache.fetchedAt < JWKS_TTL_MS) return jwksCache.keys;

  const res = await fetch(`https://${teamDomain}/cdn-cgi/access/certs`);
  if (!res.ok) throw new Error(`cannot load access certs: HTTP ${res.status}`);
  const data = (await res.json()) as { keys?: JsonWebKey[] };
  const keys = new Map<string, JsonWebKey>();
  for (const k of data.keys ?? []) {
    const kid = (k as { kid?: string }).kid;
    if (kid) keys.set(kid, k);
  }
  jwksCache = { fetchedAt: now, keys };
  return keys;
}

export async function verifyAccessJwt(request: Request, env: Env): Promise<AccessResult> {
  const token = request.headers.get("cf-access-jwt-assertion");
  if (!token) return { ok: false, reason: "missing Cf-Access-Jwt-Assertion" };

  const parts = token.split(".");
  if (parts.length !== 3) return { ok: false, reason: "malformed token" };

  const [rawHeader, rawPayload, rawSig] = parts as [string, string, string];
  let header: { alg?: string; kid?: string };
  let payload: {
    aud?: string | string[];
    iss?: string;
    exp?: number;
    nbf?: number;
    email?: string;
  };
  try {
    header = JSON.parse(new TextDecoder().decode(b64urlDecode(rawHeader)));
    payload = JSON.parse(new TextDecoder().decode(b64urlDecode(rawPayload)));
  } catch {
    return { ok: false, reason: "bad token encoding" };
  }

  if (header.alg !== "RS256" || !header.kid) return { ok: false, reason: "unsupported alg" };

  const teamDomain = (env.ACCESS_TEAM_DOMAIN ?? "").trim();
  let keys: Map<string, JsonWebKey>;
  try {
    keys = await loadJwks(teamDomain);
  } catch {
    return { ok: false, reason: "jwks unavailable" };
  }

  const jwk = keys.get(header.kid);
  if (!jwk) return { ok: false, reason: "unknown kid" };

  let valid = false;
  try {
    const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
    valid = await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5",
      key,
      b64urlDecode(rawSig),
      new TextEncoder().encode(`${rawHeader}.${rawPayload}`),
    );
  } catch {
    return { ok: false, reason: "verify error" };
  }
  if (!valid) return { ok: false, reason: "bad signature" };

  const now = Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== "number" || payload.exp <= now) return { ok: false, reason: "expired" };
  if (typeof payload.nbf === "number" && payload.nbf > now + 60) return { ok: false, reason: "not yet valid" };

  const auds = audienceList(env);
  const tokenAuds = Array.isArray(payload.aud) ? payload.aud : [payload.aud ?? ""];
  if (!tokenAuds.some((a) => auds.includes(a))) return { ok: false, reason: "aud mismatch" };

  const iss = typeof payload.iss === "string" ? payload.iss : "";
  if (iss !== `https://${teamDomain}` && !iss.startsWith(`https://${teamDomain}/`)) {
    return { ok: false, reason: "iss mismatch" };
  }

  return { ok: true, email: payload.email };
}
