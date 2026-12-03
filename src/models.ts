import { buildAnthropicUpstream } from "./adapters/anthropic.js";
import { buildOpenAIUpstream } from "./adapters/openai.js";
import { decryptSecret } from "./lib/crypto.js";
import { validateUpstreamUrl } from "./lib/url.js";
import { listRoutes } from "./repo/routes.js";
import { listUpstreams } from "./repo/upstreams.js";
import { modelAllowed, routingOrder } from "./router.js";
import type { ApiKey, Env, Upstream } from "./types.js";

interface Model {
  id: string;
  object: "model";
  owned_by: string;
}

async function upstreamModels(upstream: Upstream, env: Env, signal: AbortSignal): Promise<Map<string, Model>> {
  const config = { ...upstream, baseUrl: validateUpstreamUrl(upstream.baseUrl) };
  const secret = await decryptSecret(upstream.apiKeyEnc, env.MASTER_ENCRYPTION_KEY ?? "");
  const anthropic = upstream.provider === "anthropic";
  const request = anthropic ? buildAnthropicUpstream({}, config, secret) : buildOpenAIUpstream({}, config, secret);
  const url = new URL(request.url.replace(/\/(?:chat\/completions|messages)$/, "/models"));
  const models = new Map<string, Model>();

  for (let page = 0; page < 5; page++) {
    const response = await fetch(url.toString(), { headers: request.headers, redirect: "manual", signal });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error("model catalog request failed");
    }
    const catalog = await response.json<{ data: { id: string; owned_by?: string }[]; has_more?: boolean; last_id?: string }>();
    if (!Array.isArray(catalog?.data)) throw new Error("invalid model catalog");
    for (const item of catalog.data) {
      if (typeof item?.id !== "string" || !item.id.trim()) continue;
      models.set(item.id, { id: item.id, object: "model", owned_by: typeof item.owned_by === "string" ? item.owned_by : upstream.provider });
    }
    if (!anthropic || !catalog.has_more) return models;
    if (!catalog.last_id || url.searchParams.get("after_id") === catalog.last_id) break;
    url.searchParams.set("after_id", catalog.last_id);
  }
  throw new Error("incomplete model catalog");
}

export async function listKeyModels(env: Env, key: ApiKey) {
  const allowed = new Set(key.upstreamIds);
  if (!allowed.size) return { data: [], failed: 0, total: 0 };
  const [upstreams, routes] = await Promise.all([listUpstreams(env.DB), listRoutes(env.DB)]);
  const pending = upstreams.filter((u) => u.enabled && allowed.has(u.id));
  const enabled = new Set(pending.map((u) => u.id));
  const catalogs = new Map<string, Map<string, Model>>();
  const signal = AbortSignal.timeout(8_000);
  // Keep the number of simultaneous outbound connections bounded.
  while (pending.length && !signal.aborted) {
    await Promise.allSettled(pending.splice(0, 5).map(async (upstream) => {
      catalogs.set(upstream.id, await upstreamModels(upstream, env, signal));
    }));
  }

  const ids = new Set([...catalogs.values()].flatMap((catalog) => [...catalog.keys()]));
  const data = [...ids].sort().flatMap((id) => {
    if (!modelAllowed(key, id)) return [];
    // Match actual request routing, including when the selected upstream's catalog failed.
    const selected = routingOrder(key, routes, id).find((upstreamId) => enabled.has(upstreamId));
    const model = selected ? catalogs.get(selected)?.get(id) : undefined;
    return model ? [model] : [];
  });
  return { data, failed: enabled.size - catalogs.size, total: enabled.size };
}
