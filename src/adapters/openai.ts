import type { Upstream } from "../types.js";
import { safeExtraHeaders } from "../lib/headers.js";

const DEEPSEEK_PREFIX_PATHS = new Set(["", "/v1", "/beta", "/chat/completions", "/v1/chat/completions", "/beta/chat/completions"]);

function isDeepSeekPrefixEndpoint(baseUrl: string): boolean {
  try {
    const url = new URL(baseUrl);
    return url.protocol === "https:" && url.hostname === "api.deepseek.com"
      && (!url.port || url.port === "443") && DEEPSEEK_PREFIX_PATHS.has(url.pathname.replace(/\/+$/, ""));
  } catch {
    return false;
  }
}

/** Prefix completion is a provider feature, not part of the generic OpenAI protocol. */
export function supportsPrefixCompletion(upstream: Upstream, body: any): boolean {
  const model = String(body.model ?? "");
  // New DeepSeek models may default to thinking without an explicit parameter.
  // Keep the known non-thinking legacy alias; otherwise require an explicit opt-out.
  const nonThinking = model === "deepseek-chat" || body.thinking?.type === "disabled";
  return upstream.provider !== "anthropic" && isDeepSeekPrefixEndpoint(upstream.baseUrl)
    && nonThinking && !/reasoner|thinking/i.test(model)
    && body.thinking?.type !== "enabled" && body.enable_thinking !== true;
}

export function normalizeBaseUrl(baseUrl: string, beta = false): string {
  const b = baseUrl.replace(/\/+$/, "");
  if (beta && isDeepSeekPrefixEndpoint(b)) {
    const url = new URL(b);
    url.pathname = url.pathname.endsWith("/chat/completions") ? "/beta/chat/completions" : "/beta";
    return url.toString().replace(/\/+$/, "");
  }
  return b;
}

export function buildOpenAIUpstream(body: any, upstream: Upstream, apiKey: string): { url: string; headers: Record<string, string>; body: any } {
  const supportsPrefix = supportsPrefixCompletion(upstream, body);
  const beta = !!body.__beta && supportsPrefix;
  const b: any = { ...body };
  delete b.__beta;
  if (!supportsPrefix && Array.isArray(b.messages)) {
    b.messages = b.messages.map((message: any) => {
      const out = { ...message };
      delete out.prefix;
      return out;
    });
  }

  const base = normalizeBaseUrl(upstream.baseUrl, beta);
  const url = base.endsWith("/chat/completions") ? base : `${base}/chat/completions`;

  // 自定义头先展开，认证头最后写入，确保不可被覆盖
  const headers: Record<string, string> = {
    ...safeExtraHeaders(upstream.extraHeaders),
    "content-type": "application/json",
    authorization: `Bearer ${apiKey}`,
    accept: b.stream ? "text/event-stream" : "application/json",
  };
  return { url, headers, body: b };
}
