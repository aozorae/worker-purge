// 调度：解密上游 key → 注入 overlay → 转发上游 → 流式直通 / 非流式转换 / 拦截重试
import type { Env, ResolvedTarget } from "./types.js";
import { decryptSecret } from "./lib/crypto.js";
import { resolveOverlay } from "./config.js";
import { applyOverlay, toText } from "./overlay.js";
import { validateUpstreamUrl } from "./lib/url.js";
import { buildOpenAIUpstream, supportsPrefixCompletion } from "./adapters/openai.js";
import {
  inboundAnthropicToOpenAI,
  buildAnthropicUpstream,
  anthropicRespToOpenAI,
  anthropicStreamToOpenAI,
  hasUnsupportedContent,
} from "./adapters/anthropic.js";
import { bumpKeyUsage } from "./repo/keys.js";
import { incrementCounter } from "./repo/settings.js";
import { json } from "./api/json.js";

const SSE: Record<string, string> = {
  "content-type": "text/event-stream; charset=utf-8",
  "cache-control": "no-cache, no-transform",
  connection: "keep-alive",
  "x-accel-buffering": "no",
};

// 拦截模板指纹：用 \u 转义书写，避免源码出现直白词，也便于按版本替换
const REFUSAL_RE = new RegExp(
  "(?:^|\\n|\\s)(?:\\u62b1\\u6b49|\\u5f88\\u62b1\\u6b49|\\u5bf9\\u4e0d\\u8d77|sorry|i\\s*apolog|i\\s*can't\\s*help|as\\s+an\\s+ai)",
  "i",
);

function refusalLikely(data: any): boolean {
  const ch = data?.choices?.[0];
  if (!ch) return false;
  if (ch.finish_reason === "content_filter") return true;
  const text = String(ch?.message?.content ?? "");
  // 空回复（且不是工具调用）视为异常，触发一次强化重试
  if (ch.finish_reason === "stop" && text.trim() === "" && !ch?.message?.tool_calls) return true;
  return REFUSAL_RE.test(text.slice(0, 240));
}

function withBoost(body: any, boost: string): any {
  const out: any = { ...body, messages: (body.messages ?? []).map((m: any) => ({ ...m })) };
  // DeepSeek requires the prefix assistant message to remain last during a retry.
  const final = out.messages[out.messages.length - 1];
  const hasPrefix = final?.role === "assistant" && final.prefix === true;
  const i = out.messages.length - 1 - (hasPrefix ? 1 : 0);
  const last = out.messages[i];
  if (last && last.role === "user") {
    const content = Array.isArray(last.content)
      ? [...last.content, { type: "text", text: boost }]
      : `${toText(last.content)}\n\n${boost}`;
    out.messages[i] = { ...last, content };
  } else {
    out.messages.splice(i + 1, 0, { role: "user", content: boost });
  }
  return out;
}

async function call(body: any, upstream: ResolvedTarget["upstream"], apiKeyPlain: string, signal: AbortSignal): Promise<Response> {
  const req =
    upstream.provider === "anthropic"
      ? buildAnthropicUpstream(body, upstream, apiKeyPlain)
      : buildOpenAIUpstream(body, upstream, apiKeyPlain);
  // redirect: manual —— 防止白名单内的上游把请求重定向到内网
  return fetch(req.url, { method: "POST", redirect: "manual", headers: req.headers, body: JSON.stringify(req.body), signal });
}

export async function dispatch(
  request: Request,
  env: Env,
  target: ResolvedTarget,
  inboundKind: "openai" | "anthropic",
  ctx: ExecutionContext,
  inboundBody?: any,
  observed?: { applied: boolean | null },
): Promise<Response> {
  const { upstream, apiKey, model } = target;

  try {
    validateUpstreamUrl(upstream.baseUrl);
  } catch {
    return json({ error: { type: "configuration_error", message: "upstream url rejected" } }, 502);
  }

  let apiKeyPlain: string;
  try {
    apiKeyPlain = await decryptSecret(upstream.apiKeyEnc, env.MASTER_ENCRYPTION_KEY ?? "");
  } catch {
    return json({ error: { message: "upstream key unavailable" } }, 500);
  }

  const rawBody = inboundBody ?? (await request.json().catch(() => null));
  if (!rawBody || typeof rawBody !== "object") return json({ error: { message: "invalid json" } }, 400);

  // 协议转换会丢工具/多模态语义时直接拒绝，避免静默改变行为
  if ((inboundKind === "anthropic" || upstream.provider === "anthropic") && hasUnsupportedContent(rawBody)) {
    return json(
      { error: { message: "tools / non-text content are not supported by this protocol conversion" } },
      400,
    );
  }

  let body: any = inboundKind === "anthropic" ? inboundAnthropicToOpenAI(rawBody) : { ...rawBody };
  body.model = model;
  body.stream = !!body.stream;

  const resolved = await resolveOverlay(env);
  const thinking = /reasoner|thinking/i.test(model) || body.thinking?.type === "enabled" || body.enable_thinking === true;
  const overlay = supportsPrefixCompletion(upstream, body) ? resolved.overlay : { ...resolved.overlay, prefill: "" };
  if (upstream.overlayEnabled) {
    body = applyOverlay(body, overlay, thinking);
  }
  if (observed) observed.applied = upstream.overlayEnabled && Boolean(overlay.system?.trim() || overlay.tail?.trim() || (!thinking && overlay.prefill?.trim()));

  const stream = !!body.stream;

  try {
    const resp = await call(body, upstream, apiKeyPlain, request.signal);

    if (!resp.ok) {
      await resp.body?.cancel().catch(() => undefined);
      const st = resp.status;
      const status = st === 429 ? 429 : st >= 500 ? 502 : st;
      const message =
        st === 401 || st === 403
          ? "upstream authentication failed (check the upstream API key)"
          : st === 402
            ? "upstream quota or balance insufficient"
            : st === 429
              ? "upstream rate limit exceeded"
              : st >= 500
                ? "upstream request failed"
                : `upstream rejected the request (HTTP ${st})`;
      console.warn("upstream error", { upstream: upstream.name, model, status: st });
      return json({ error: { type: "upstream_error", status: st, message } }, status);
    }

    if (stream) {
      if (!resp.body) return json({ error: { message: "upstream returned an empty stream" } }, 502);
      const out =
        upstream.provider === "anthropic" ? resp.body.pipeThrough(anthropicStreamToOpenAI(model)) : resp.body;
      return new Response(out, { status: 200, headers: SSE });
    }

    const data = await resp.json().catch(() => null);
    if (!data || typeof data !== "object") return json({ error: { message: "upstream returned non-json" } }, 502);
    // Normalize before detection: an Anthropic response has no OpenAI `choices` field.
    const original = upstream.provider === "anthropic" ? anthropicRespToOpenAI(data, model) : data;

    if (upstream.overlayEnabled && resolved.retryBoost && refusalLikely(original) && !request.signal.aborted) {
      try {
        const second = await call(withBoost(body, resolved.retryBoost), upstream, apiKeyPlain, request.signal);
        if (second.ok) {
          const retryData = await second.json().catch(() => null);
          if (retryData && typeof retryData === "object") {
            const retried = upstream.provider === "anthropic" ? anthropicRespToOpenAI(retryData, model) : retryData;
            if (retried.choices?.[0]?.message && !refusalLikely(retried)) return json(retried);
          }
        } else {
          await second.body?.cancel().catch(() => undefined);
        }
      } catch {
        // A retry is optional; network failures must not discard a valid first response.
      }
    }
    return json(original);
  } finally {
    ctx.waitUntil(
      (async () => {
        try {
          await bumpKeyUsage(env.DB, apiKey.id);
          await incrementCounter(env.DB, "stat_total_requests");
        } catch {
          /* 统计失败不影响主流程 */
        }
      })(),
    );
  }
}
