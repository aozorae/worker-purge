// SSE 汇总工具：保留给完整流摘要与测试使用；运行时调度优先走 armor-v3 的增量窥探，正常流不整段缓冲。
export interface SseSummary {
  content: string;
  toolCalls: boolean;
  finishReason: string | null;
}

export function summarizeSse(raw: string, anthropic = false): SseSummary {
  const out: SseSummary = { content: "", toolCalls: false, finishReason: null };
  for (const line of raw.split(/\r?\n/)) {
    if (!line.startsWith("data:")) continue;
    const payload = line.slice(5).trim();
    if (!payload || payload === "[DONE]") continue;
    let obj: any;
    try { obj = JSON.parse(payload); } catch { continue; }
    if (anthropic) {
      if (obj.type === "content_block_delta" && obj.delta?.type === "text_delta") out.content += obj.delta.text ?? "";
      if (obj.type === "content_block_start" && obj.content_block?.type === "tool_use") out.toolCalls = true;
      if (obj.type === "message_delta" && obj.delta?.stop_reason) out.finishReason = obj.delta.stop_reason;
      continue;
    }
    const ch = obj.choices?.[0];
    if (!ch) continue;
    out.content += ch.delta?.content ?? "";
    if (ch.delta?.tool_calls?.length) out.toolCalls = true;
    if (ch.finish_reason) out.finishReason = ch.finish_reason;
  }
  return out;
}
