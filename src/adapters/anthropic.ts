// Anthropic 原生协议：入站转换（Anthropic→OpenAI）+ 出站转换（OpenAI→Anthropic）+ 流式事件重写
import type { Upstream } from "../types.js";
import { toText } from "../overlay.js";
import { safeExtraHeaders } from "../lib/headers.js";

export function hasUnsupportedContent(body: any): boolean {
  if (Array.isArray(body.tools) && body.tools.length) return true;
  if (body.tool_choice) return true;
  for (const m of body.messages ?? []) {
    if (m && m.tool_calls) return true;
    if (m && Array.isArray(m.content) && m.content.some((b: any) => b && typeof b === "object" && b.type !== "text")) return true;
  }
  return false;
}

export function inboundAnthropicToOpenAI(body: any): any {
  const messages: any[] = [];
  const sys = toText(body.system).trim();
  if (sys) messages.push({ role: "system", content: sys });
  for (const m of body.messages ?? []) {
    const t = toText(m.content);
    if (!t) continue;
    messages.push({ role: m.role === "assistant" ? "assistant" : "user", content: t });
  }
  const out: any = { messages, stream: !!body.stream, max_tokens: body.max_tokens ?? 4096 };
  if (typeof body.temperature === "number") out.temperature = body.temperature;
  if (typeof body.top_p === "number") out.top_p = body.top_p;
  if (Array.isArray(body.stop_sequences) && body.stop_sequences.length) out.stop = body.stop_sequences;
  return out;
}

export function openAIToAnthropic(body: any): any {
  const messages: any[] = [];
  const sysParts: string[] = [];
  for (const m of body.messages ?? []) {
    if (m.role === "system" || m.role === "developer") sysParts.push(toText(m.content));
    else messages.push({ role: m.role, content: toText(m.content) });
  }
  const requested = body.max_tokens ?? body.max_completion_tokens ?? 4096;
  const maxTokens = Number.isInteger(requested) && requested > 0 ? requested : 4096;
  const out: any = { model: body.model ?? "claude-sonnet-4-20250514", messages, max_tokens: maxTokens, stream: !!body.stream };
  if (sysParts.length) out.system = sysParts.join("\n\n");
  if (typeof body.temperature === "number") out.temperature = body.temperature;
  if (body.stop) out.stop_sequences = Array.isArray(body.stop) ? body.stop : [body.stop];
  return out;
}

export function buildAnthropicUpstream(body: any, upstream: Upstream, apiKey: string): { url: string; headers: Record<string, string>; body: any } {
  const an = openAIToAnthropic(body);
  const base = upstream.baseUrl.replace(/\/+$/, "");
  const url = base.endsWith("/v1/messages") ? base : `${base.endsWith("/v1") ? base : `${base}/v1`}/messages`;
  const headers: Record<string, string> = {
    ...safeExtraHeaders(upstream.extraHeaders),
    "content-type": "application/json",
    "x-api-key": apiKey, // 认证头最后写入
    "anthropic-version": "2023-06-01",
    accept: an.stream ? "text/event-stream" : "application/json",
  };
  return { url, headers, body: an };
}

function mapStop(reason: string | null | undefined): string {
  if (reason === "end_turn") return "stop";
  if (reason === "max_tokens") return "length";
  if (reason === "tool_use") return "tool_calls";
  return reason ?? "stop";
}

export function anthropicRespToOpenAI(data: any, model: string): any {
  const text = (data.content ?? []).map((c: any) => (c.type === "text" ? c.text : "")).join("");
  const it = data.usage?.input_tokens ?? 0;
  const ot = data.usage?.output_tokens ?? 0;
  return {
    id: data.id ?? "chatcmpl-" + Math.random().toString(36).slice(2),
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [{ index: 0, message: { role: "assistant", content: text }, finish_reason: mapStop(data.stop_reason) }],
    usage: { prompt_tokens: it, completion_tokens: ot, total_tokens: it + ot },
  };
}

export function anthropicStreamToOpenAI(model: string): TransformStream {
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let buffer = "";
  let finishReason: string | null = null;
  let failed = false;
  let promptTokens = 0;
  let completionTokens = 0;
  const id = "chatcmpl-" + Math.random().toString(36).slice(2);

  const send = (controller: TransformStreamDefaultController, obj: any) =>
    controller.enqueue(encoder.encode(`data: ${JSON.stringify(obj)}\n\n`));

  const chunk = (delta: any, finish: string | null = null) => ({
    id,
    object: "chat.completion.chunk",
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [{ index: 0, delta, finish_reason: finish }],
  });

  const consume = (raw: string, controller: TransformStreamDefaultController) => {
    let obj: any;
    try {
      obj = JSON.parse(raw);
    } catch {
      return;
    }
    if (obj.type === "error") {
      failed = true;
      send(controller, { error: { type: "upstream_stream_error", message: "upstream stream failed" } });
      return;
    }
    if (obj.type === "content_block_delta" && obj.delta?.type === "text_delta" && obj.delta.text) {
      send(controller, chunk({ content: obj.delta.text }));
    } else if (obj.type === "message_delta") {
      if (obj.delta?.stop_reason) finishReason = mapStop(obj.delta.stop_reason);
      if (obj.usage?.output_tokens) completionTokens = obj.usage.output_tokens;
    } else if (obj.type === "message_start" && obj.message?.usage?.input_tokens) {
      promptTokens = obj.message.usage.input_tokens;
    }
  };

  return new TransformStream({
    start(controller) {
      send(controller, chunk({ role: "assistant" }));
    },
    transform(chunkBytes, controller) {
      buffer += decoder.decode(chunkBytes, { stream: true });
      let idx;
      while ((idx = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        if (!line.startsWith("data:")) continue;
        const data = line.slice(5).trim();
        if (data) consume(data, controller);
      }
    },
    flush(controller) {
      buffer += decoder.decode();
      for (const line of buffer.split(/\r?\n/)) {
        const t = line.trim();
        if (t.startsWith("data:")) {
          const d = t.slice(5).trim();
          if (d) consume(d, controller);
        }
      }
      if (failed) return;
      send(controller, {
        ...chunk({}, finishReason ?? "stop"),
        usage: { prompt_tokens: promptTokens, completion_tokens: completionTokens, total_tokens: promptTokens + completionTokens },
      });
      controller.enqueue(encoder.encode("data: [DONE]\n\n"));
    },
  });
}
