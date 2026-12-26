// 管理 API 路由（/api/*，会话校验在 index.ts 统一完成）
import type { ApiKey, Env, ModelRoute, Provider, Route, Upstream } from "../types.js";
import { json, readJson, badRequest } from "./json.js";
import { encryptSecret, sha256Hex, randomHex } from "../lib/crypto.js";
import { now, uuid } from "../lib/db.js";
import { validateUpstreamUrl } from "../lib/url.js";
import { sanitizeExtraHeaders } from "../lib/headers.js";
import * as upstreamRepo from "../repo/upstreams.js";
import * as keyRepo from "../repo/keys.js";
import * as routeRepo from "../repo/routes.js";
import * as settingsRepo from "../repo/settings.js";
import * as auditRepo from "../repo/audit.js";
import { resolveOverlay } from "../config.js";
import { listRequests, readRequest, retentionStart } from '../repo/requests.js';

const PROVIDERS: Provider[] = ["openai", "anthropic", "gemini", "openai-compatible"];
const MAX_NAME = 128;
const MAX_MODEL_PATTERN = 128;
const MAX_ROUTES = 100;
const MAX_IDS = 100;

class ValidationError extends Error {}

function requireBaseUrl(v: unknown): string {
  const raw = requireStr(v, "baseUrl", 512);
  try {
    return validateUpstreamUrl(raw);
  } catch (e) {
    throw new ValidationError(e instanceof Error ? e.message : "invalid baseUrl");
  }
}

function requireHeaders(v: unknown): Record<string, string> {
  const obj = optObj(v);
  try {
    return sanitizeExtraHeaders(obj);
  } catch (e) {
    throw new ValidationError(e instanceof Error ? e.message : "invalid extraHeaders");
  }
}

/** DeepSeek 官方 key 以 sk- 开头；存错格式会在调用时才 401，这里提前拦住。 */
function assertKeyFormat(baseUrl: string, apiKey: string): void {
  if (!apiKey) return;
  let host = "";
  try {
    host = new URL(baseUrl).hostname.toLowerCase();
  } catch {
    return;
  }
  if ((host === "api.deepseek.com" || host.endsWith(".deepseek.com")) && !apiKey.startsWith("sk-")) {
    throw new ValidationError("DeepSeek API key should start with sk- (check you pasted the right key)");
  }
}

function requireStr(v: unknown, name: string, max = MAX_NAME): string {
  if (typeof v !== "string" || !v.trim()) throw new ValidationError(`${name} required`);
  const s = v.trim();
  if (s.length > max) throw new ValidationError(`${name} too long`);
  return s;
}
function optStr(v: unknown): string {
  return typeof v === "string" ? v : "";
}
function optBool(v: unknown, d = false): boolean {
  return typeof v === "boolean" ? v : d;
}
function nonNegInt(v: unknown, name: string, d = 0): number {
  if (v === undefined) return d;
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0) throw new ValidationError(`${name} must be a non-negative integer`);
  return v;
}
function requireProvider(v: unknown): Provider {
  if (typeof v !== "string" || !PROVIDERS.includes(v as Provider)) throw new ValidationError("invalid provider");
  return v as Provider;
}
function optObj(v: unknown): Record<string, unknown> {
  if (v == null) return {};
  if (typeof v !== "object" || Array.isArray(v)) throw new ValidationError("extraHeaders must be an object");
  return v as Record<string, unknown>;
}
function optStrArr(v: unknown): string[] | null {
  if (v == null) return null;
  const arr = Array.isArray(v) ? v.map((x) => String(x)).filter(Boolean) : typeof v === "string" ? v.split(",").map((s) => s.trim()).filter(Boolean) : null;
  if (arr && arr.length > MAX_IDS) throw new ValidationError("too many ids");
  return arr;
}
function requireModelRoutes(v: unknown): ModelRoute[] {
  if (v == null) return [];
  if (!Array.isArray(v) || v.length > MAX_ROUTES) throw new ValidationError("invalid modelRoutes");
  return v.map((r: any) => ({ model: requireStr(r?.model, "model", MAX_MODEL_PATTERN), upstreamId: requireStr(r?.upstreamId, "upstreamId") }));
}
function assertAllowedTargets(routes: ModelRoute[], upstreamIds: string[]) {
  const allowed = new Set(upstreamIds);
  if (routes.some((route) => !allowed.has(route.upstreamId))) {
    throw new ValidationError("key modelRoutes must target an allowed upstream");
  }
}
function parseLimit(v: string | null): number {
  const n = Number(v ?? 100);
  if (!Number.isFinite(n)) return 100;
  return Math.min(500, Math.max(1, Math.trunc(n)));
}

function publicUpstream(u: Upstream) {
  return {
    id: u.id,
    name: u.name,
    baseUrl: u.baseUrl,
    provider: u.provider,
    apiKeyHint: u.apiKeyHint,
    extraHeaders: u.extraHeaders,
    overlayEnabled: u.overlayEnabled,
    enabled: u.enabled,
    createdAt: u.createdAt,
  };
}
function publicKey(k: ApiKey) {
  return { ...k, tokenHash: k.tokenHash.slice(0, 8) + "..." };
}

async function guard(fn: () => Promise<Response>): Promise<Response> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof ValidationError) return badRequest(e.message);
    console.error("admin api failed", e);
    return json({ error: { message: "internal server error" } }, 500);
  }
}

export async function handleAdmin(request: Request, env: Env, url: URL, cors: Record<string, string>): Promise<Response> {
  const p = url.pathname;
  const m = request.method;
  const wrap = (r: Response) => {
    r.headers.set('cache-control', 'private, no-store');
    for (const [k, v] of Object.entries(cors)) r.headers.set(k, v);
    return r;
  };

  if (p === "/api/upstreams" && m === "GET") return wrap(json({ items: (await upstreamRepo.listUpstreams(env.DB)).map(publicUpstream) }));
  if (p === "/api/upstreams" && m === "POST") return wrap(await guard(() => createUpstream(request, env)));
  if (p.startsWith("/api/upstreams/") && (m === "PUT" || m === "DELETE")) return wrap(await guard(() => upstreamById(request, env, p, m)));

  if (p === "/api/keys" && m === "GET") return wrap(json({ items: (await keyRepo.listApiKeys(env.DB)).map(publicKey) }));
  if (p === "/api/keys" && m === "POST") return wrap(await guard(() => createKey(request, env)));
  if (p.startsWith("/api/keys/") && (m === "PUT" || m === "DELETE")) return wrap(await guard(() => keyById(request, env, p, m)));

  if (p === "/api/routes" && m === "GET") return wrap(json({ items: await routeRepo.listRoutes(env.DB) }));
  if (p === "/api/routes" && m === "POST") return wrap(await guard(() => createRoute(request, env)));
  if (p.startsWith("/api/routes/") && (m === "PUT" || m === "DELETE")) return wrap(await guard(() => routeById(request, env, p, m)));

  if (p === "/api/settings" && m === "GET") return wrap(await guard(async () => {
    const saved = await settingsRepo.getOverlaySettings(env.DB);
    const resolved = await resolveOverlay(env);
    return json({
      ...saved,
      effective: resolved.overlay,
      source: resolved.source,
      envOverride: resolved.source === "env",
      version: resolved.version,
    });
  }));
  if (p === "/api/settings" && m === "PUT") return wrap(await guard(() => putSettings(request, env)));

  if (p === "/api/stats" && m === "GET") return wrap(json(await stats(env)));
  if (p === '/api/requests' && m === 'GET') return wrap(await guard(async () => {
    const before = Number(url.searchParams.get('before') ?? Number.MAX_SAFE_INTEGER);
    if (!Number.isSafeInteger(before) || before < 1) return badRequest('invalid cursor');
    return json(await listRequests(env.DB, before, Math.min(50, parseLimit(url.searchParams.get('limit')))));
  }));
  if (/^\/api\/requests\/\d+$/.test(p) && m === 'GET') return wrap(await guard(async () => {
    const item = await readRequest(env, Number(p.split('/').pop()));
    return item ? json(item) : json({error:{message:'记录不存在或已过期'}},404);
  }));
  if (p === "/api/logs" && m === "GET") return wrap(json({ items: await auditRepo.listAudit(env.DB, parseLimit(url.searchParams.get("limit"))) }));

  return wrap(json({ error: { message: "not found" } }, 404));
}

async function assertUpstreamsExist(env: Env, ids: string[]): Promise<void> {
  for (const id of [...new Set(ids)]) {
    const u = await upstreamRepo.getUpstream(env.DB, id);
    if (!u) throw new ValidationError(`unknown upstream: ${id}`);
  }
}

/* ---------- upstreams ---------- */

async function createUpstream(request: Request, env: Env): Promise<Response> {
  const b = (await readJson(request)) ?? {};
  const name = requireStr(b.name, "name");
  const baseUrl = requireBaseUrl(b.baseUrl);
  const provider = b.provider === undefined ? "openai" : requireProvider(b.provider);
  const apiKey = optStr(b.apiKey);
  assertKeyFormat(baseUrl, apiKey);

  let apiKeyEnc = "";
  let apiKeyHint = "";
  if (apiKey) {
    if (!env.MASTER_ENCRYPTION_KEY) throw new ValidationError("MASTER_ENCRYPTION_KEY not configured");
    apiKeyEnc = await encryptSecret(apiKey, env.MASTER_ENCRYPTION_KEY);
    apiKeyHint = "..." + apiKey.slice(-4);
  }

  const u: Upstream = {
    id: uuid(),
    name,
    baseUrl,
    provider,
    apiKeyEnc,
    apiKeyHint,
    extraHeaders: requireHeaders(b.extraHeaders),
    overlayEnabled: optBool(b.overlayEnabled, true),
    enabled: optBool(b.enabled, true),
    createdAt: now(),
  };
  await upstreamRepo.createUpstream(env.DB, u);
  await auditRepo.logAudit(env.DB, { actor: "admin", action: "upstream.create", detail: name });
  return json({ item: publicUpstream(u) });
}

async function upstreamById(request: Request, env: Env, path: string, method: string): Promise<Response> {
  const id = decodeURIComponent(path.split("/").pop() ?? "");
  const existing = await upstreamRepo.getUpstream(env.DB, id);
  if (!existing) return json({ error: { message: "not found" } }, 404);

  if (method === "DELETE") {
    await upstreamRepo.deleteUpstream(env.DB, id);
    await auditRepo.logAudit(env.DB, { actor: "admin", action: "upstream.delete", detail: existing.name });
    return json({ ok: true });
  }

  const b = (await readJson(request)) ?? {};
  const nextBaseUrl = b.baseUrl === undefined ? existing.baseUrl : requireBaseUrl(b.baseUrl);
  let apiKeyEnc = existing.apiKeyEnc;
  let apiKeyHint = existing.apiKeyHint;
  const apiKey = optStr(b.apiKey);
  assertKeyFormat(nextBaseUrl, apiKey);
  if (apiKey) {
    if (!env.MASTER_ENCRYPTION_KEY) throw new ValidationError("MASTER_ENCRYPTION_KEY not configured");
    apiKeyEnc = await encryptSecret(apiKey, env.MASTER_ENCRYPTION_KEY);
    apiKeyHint = "..." + apiKey.slice(-4);
  }
  const u: Upstream = {
    ...existing,
    name: requireStr(b.name, "name"),
    baseUrl: nextBaseUrl,
    provider: b.provider === undefined ? existing.provider : requireProvider(b.provider),
    apiKeyEnc,
    apiKeyHint,
    extraHeaders: b.extraHeaders !== undefined ? requireHeaders(b.extraHeaders) : existing.extraHeaders,
    overlayEnabled: optBool(b.overlayEnabled, existing.overlayEnabled),
    enabled: optBool(b.enabled, existing.enabled),
  };
  await upstreamRepo.updateUpstream(env.DB, u);
  await auditRepo.logAudit(env.DB, { actor: "admin", action: "upstream.update", detail: u.name });
  return json({ item: publicUpstream(u) });
}

/* ---------- keys ---------- */

async function createKey(request: Request, env: Env): Promise<Response> {
  const b = (await readJson(request)) ?? {};
  const name = requireStr(b.name, "name");
  const upstreamIds = optStrArr(b.upstreamIds) ?? [];
  const modelRoutes = requireModelRoutes(b.modelRoutes);
  assertAllowedTargets(modelRoutes, upstreamIds);
  await assertUpstreamsExist(env, [...upstreamIds, ...modelRoutes.map((r) => r.upstreamId)]);

  const token = "gw_" + randomHex(24);
  const k: ApiKey = {
    id: uuid(),
    name,
    tokenHash: await sha256Hex(token),
    upstreamIds,
    modelRoutes,
    modelAllowlist: optStrArr(b.modelAllowlist),
    rateLimitPerMin: nonNegInt(b.rateLimitPerMin, "rateLimitPerMin"),
    quotaTotal: nonNegInt(b.quotaTotal, "quotaTotal"),
    quotaUsed: 0,
    captureContent: optBool(b.captureContent),
    enabled: optBool(b.enabled, true),
    createdAt: now(),
    lastUsedAt: null,
  };
  await keyRepo.createApiKey(env.DB, k);
  await auditRepo.logAudit(env.DB, { actor: "admin", action: "key.create", detail: name });
  return json({ key: publicKey(k), plaintext: token });
}

async function keyById(request: Request, env: Env, path: string, method: string): Promise<Response> {
  const id = decodeURIComponent(path.split("/").pop() ?? "");
  const existing = (await keyRepo.listApiKeys(env.DB)).find((k) => k.id === id);
  if (!existing) return json({ error: { message: "not found" } }, 404);

  if (method === "DELETE") {
    await keyRepo.deleteApiKey(env.DB, id);
    await auditRepo.logAudit(env.DB, { actor: "admin", action: "key.delete", detail: existing.name });
    return json({ ok: true });
  }

  const b = (await readJson(request)) ?? {};
  const upstreamIds = b.upstreamIds !== undefined ? (optStrArr(b.upstreamIds) ?? []) : existing.upstreamIds;
  const modelRoutes = b.modelRoutes !== undefined ? requireModelRoutes(b.modelRoutes) : existing.modelRoutes;
  if (b.modelRoutes !== undefined) assertAllowedTargets(modelRoutes, upstreamIds);
  await assertUpstreamsExist(env, [...upstreamIds, ...modelRoutes.map((r) => r.upstreamId)]);

  const k: ApiKey = {
    ...existing,
    name: optStr(b.name) || existing.name,
    upstreamIds,
    modelRoutes,
    modelAllowlist: b.modelAllowlist !== undefined ? optStrArr(b.modelAllowlist) : existing.modelAllowlist,
    rateLimitPerMin: nonNegInt(b.rateLimitPerMin, "rateLimitPerMin", existing.rateLimitPerMin),
    quotaTotal: nonNegInt(b.quotaTotal, "quotaTotal", existing.quotaTotal),
    captureContent: optBool(b.captureContent, existing.captureContent),
    enabled: optBool(b.enabled, existing.enabled),
  };
  await keyRepo.updateApiKey(env.DB, k);
  await auditRepo.logAudit(env.DB, { actor: "admin", action: "key.update", detail: k.name });
  return json({ item: publicKey(k) });
}

/* ---------- routes ---------- */

async function createRoute(request: Request, env: Env): Promise<Response> {
  const b = (await readJson(request)) ?? {};
  const upstreamId = requireStr(b.upstreamId, "upstreamId");
  await assertUpstreamsExist(env, [upstreamId]);
  const rt: Route = {
    id: uuid(),
    modelPattern: requireStr(b.modelPattern, "modelPattern", MAX_MODEL_PATTERN),
    upstreamId,
    priority: nonNegInt(b.priority, "priority"),
    enabled: optBool(b.enabled, true),
  };
  await routeRepo.createRoute(env.DB, rt);
  await auditRepo.logAudit(env.DB, { actor: "admin", action: "route.create", detail: rt.modelPattern });
  return json({ item: rt });
}

async function routeById(request: Request, env: Env, path: string, method: string): Promise<Response> {
  const id = decodeURIComponent(path.split("/").pop() ?? "");
  const existing = (await routeRepo.listRoutes(env.DB)).find((r) => r.id === id);
  if (!existing) return json({ error: { message: "not found" } }, 404);

  if (method === "DELETE") {
    await routeRepo.deleteRoute(env.DB, id);
    return json({ ok: true });
  }

  const b = (await readJson(request)) ?? {};
  const upstreamId = optStr(b.upstreamId) || existing.upstreamId;
  await assertUpstreamsExist(env, [upstreamId]);
  const rt: Route = {
    ...existing,
    modelPattern: b.modelPattern === undefined ? existing.modelPattern : requireStr(b.modelPattern, "modelPattern", MAX_MODEL_PATTERN),
    upstreamId,
    priority: nonNegInt(b.priority, "priority", existing.priority),
    enabled: optBool(b.enabled, existing.enabled),
  };
  await routeRepo.updateRoute(env.DB, rt);
  return json({ item: rt });
}

/* ---------- settings / stats ---------- */

async function putSettings(request: Request, env: Env): Promise<Response> {
  const b = (await readJson(request)) ?? {};
  await settingsRepo.setOverlaySettings(env.DB, {
    system: optStr(b.system),
    tail: optStr(b.tail),
    prefill: optStr(b.prefill),
  });
  await auditRepo.logAudit(env.DB, { actor: "admin", action: "settings.update", detail: "overlay" });
  return json({ ok: true });
}

async function stats(env: Env): Promise<any> {
  const [up, keys, routes, total] = await Promise.all([
    upstreamRepo.listUpstreams(env.DB),
    keyRepo.listApiKeys(env.DB),
    routeRepo.listRoutes(env.DB),
    settingsRepo.getCounter(env.DB, "stat_total_requests"),
  ]);
  const [recent, latest] = await Promise.all([
    env.DB.prepare('SELECT COUNT(*) AS n FROM request_records WHERE ts > ?').bind(now()-3600).first(),
    env.DB.prepare('SELECT ts,applied FROM request_records WHERE ts > ? ORDER BY ts DESC, id DESC LIMIT 1').bind(retentionStart()).first(),
  ]);
  return {
    upstreamCount: up.length,
    keyCount: keys.length,
    routeCount: routes.length,
    totalRequests: total,
    recentRequests: recent?.n ?? 0,
    enabledUpstreams: up.filter(u => u.enabled).length,
    overlayUpstreams: up.filter(u => u.enabled && u.overlayEnabled).length,
    latest,
  };
}
