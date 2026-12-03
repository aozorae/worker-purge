import type { ApiKey, ResolvedTarget, Route } from "./types.js";
import { sha256Hex } from "./lib/crypto.js";
import { getApiKeyByHash } from "./repo/keys.js";
import { getUpstream } from "./repo/upstreams.js";
import { listRoutes } from "./repo/routes.js";

export interface RouteResult {
  target?: ResolvedTarget;
  error?: { status: number; message: string };
}

export function matchPattern(pattern: string, model: string): boolean {
  if (pattern === "*") return true;
  if (pattern.endsWith("*")) return model.startsWith(pattern.slice(0, -1));
  return pattern === model;
}

export async function authenticateKey(db: D1Database, token: string): Promise<ApiKey | null> {
  if (!token) return null;
  const key = await getApiKeyByHash(db, await sha256Hex(token));
  return key?.enabled ? key : null;
}

export function modelAllowed(key: ApiKey, model: string): boolean {
  return !key.modelAllowlist?.length || key.modelAllowlist.some((pattern) => matchPattern(pattern, model));
}

export function routingOrder(key: ApiKey, routes: Route[], model: string): string[] {
  const allowed = new Set(key.upstreamIds);
  const candidates = [
    ...key.modelRoutes.filter((r) => matchPattern(r.model, model)).map((r) => r.upstreamId),
    ...routes.filter((r) => r.enabled && matchPattern(r.modelPattern, model)).map((r) => r.upstreamId),
    ...allowed,
  ];
  return [...new Set(candidates.filter((id) => allowed.has(id)))];
}

export async function resolveTarget(db: D1Database, tokenPlain: string, model: string): Promise<RouteResult> {
  if (!tokenPlain) return { error: { status: 401, message: "missing api key" } };

  const key = await authenticateKey(db, tokenPlain);
  if (!key) return { error: { status: 401, message: "invalid api key" } };

  if (!modelAllowed(key, model)) {
    return { error: { status: 403, message: "model not allowed for this key" } };
  }

  for (const id of routingOrder(key, await listRoutes(db), model)) {
    const upstream = await getUpstream(db, id);
    if (upstream?.enabled) return { target: { upstream, apiKey: key, model } };
  }

  return { error: { status: 503, message: "no upstream available" } };
}
