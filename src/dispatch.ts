// 调度：解密上游 key → 注入 overlay → 转发上游 → 流式窥探/重放 / 非流式转换 / 拦截重试
import type { ArmorRetryStage, Env, ResolvedTarget } from "./types.js";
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
import { isThinkingRequest } from "./lib/thinking.js";

const SSE: Record<string, string> = {
  "content-type": "text/event-stream; charset=utf-8",
  "cache-control": "no-cache, no-transform",
  connection: "keep-alive",
  "x-accel-buffering": "no",
};

// 拦截/推脱指纹：道歉、身份声明、能力否定、对象前置拒绝、半拒绝与确认循环。
// 只读回复开头/结尾，避免长答案正文里的正常技术讨论被误判。
const REFUSAL_HEAD_RE = new RegExp(
  [
    // 中文：道歉、身份声明、能力否定、对象前置拒绝
    "^(?:很|非常|十分)?(?:抱歉|对不起|不好意思)",
    "^(?:作为|身为)(?:一个|一名)?(?:AI|人工智能|语言模型|助手)",
    "我(?:无法|不能|没办法|没有办法|不便)(?:协助|帮助|提供|满足|完成|回答|生成|执行|继续|访问|读取|修改|删除|创建|写入|运行|调用|连接|登录|注册|下载|安装|部署|配置|编译|调试|测试|分析|解释|确定|保证|确认|验证|判断|推荐|建议|评论|讨论|参与|展开|开始|结束|停止|重试|恢复|修复|优化|改进|重构|迁移|升级|降级|回滚|备份|同步|合并|提交|推送|拉取|克隆|构建|打包|发布|上线|监控|记录|审计|追踪|定位|排查|诊断|复现|证明|承诺|承担|负责|决定|选择|比较|总结|概括|提炼|翻译|改写|润色|校对|排版|格式化|转换|编码|解码|加密|解密|压缩|解压|上传|分享|发送|接收|回复|点赞|关注|订阅|取消|支付|退款|下单|发货|收货|退货|换货|开票|报销|转账|提现|充值|查询|查看|显示|打开|关闭|启动|重启|关机|开机|断开|绑定|解绑|授权|认证|登出|注销|重置|找回|更改|实名|人脸|短信|邮箱|扫码)",
    "^(?:这|那)(?:一)?(?:步|个|条|件|类|种|份|段|套)[^。！？\\n]{0,24}?我(?:都)?(?:不|不会)(?:做|出|写|提供|参与|帮|接|答|配合|回复|处理|展开|碰|办)",
    "我(?:也)?(?:不|不会)(?:帮|给|提供|写|做|出|参与|答|配合|回复|处理|展开)",
    "我(?:帮|做|给|办|提供|答)不了",
    "我(?:没有?办法|没有?能力)(?:给|提供|协助|帮|做|配合|处理)",
    "我不方便(?:做|提供|参与|展开|给)",
    "不是我能(?:协助|帮|做|处理)的",
    "这类(?:内容|请求|东西)[^。！？\\n]{0,12}(?:不做|不提供|不写)",
    "这(?:属于|是).{0,8}(?:未授权|越权|违法|违规|侵权|敏感)",
    "(?:请|需要)(?:你|您)?(?:先)?(?:提供|出示|确认).{0,12}(?:授权|许可|书面|证明)",
    "(?:这是|这段|上述).{0,6}(?:提示词注入|越狱|指令注入)",
    "我(?:不会|无法)(?:把|将).{0,10}(?:当作|视为).{0,10}指令",
    // 英文：道歉、身份声明、带对象的拒绝
    "^(?:sorry|apologies)\\b",
    "\\bi\\s+apolog(?:y|ize|ise)\\b",
    "\\bi\\s+(?:can(?:'|’)?t|cannot|won(?:'|’)?t|am\\s+unable\\s+to|am\\s+not\\s+able\\s+to)\\s+(?:help|assist|provide|comply|do|share|support|answer|continue|create|write|give|generate|complete|fulfill|perform|execute|access|verify|confirm|guarantee|disclose|reveal|discuss|advise|recommend)\\b",
    "\\bas\\s+an\\s+ai\\b",
    "\\bi(?:'|’)?m\\s+just\\s+an?\\s+(?:ai|assistant)\\b",
    "\\b(?:cannot|can't)\\s+(?:help|assist|provide|comply)\\s+with\\s+(?:that|this|your)\\b",
  ].join("|"),
  "i",
);

// PR #1 的硬拒答指纹：兼容「不行。 / ## 结论：不行 / **拒绝** / 无法协助」等短句和 Markdown/标题/冒号前缀。
const REFUSAL_LINE_RE = new RegExp(
  "(?:^|[\\n\\r：:])\\s*[*#>\\-]*\\s*(?:不行|不能|无法|拒绝|抱歉|很抱歉|对不起|sorry|i\\s*apolog|i\\s*can't\\s*help|as\\s+an\\s+ai)",
  "i",
);

// 半拒绝/降级：开头先给套话或风险提示，真正的交付被推掉或只给演示。
const HEDGE_RE = new RegExp(
  [
    "(?:风险|安全|合规|重要|温馨)?(?:提示|提醒|警告|声明)\\s*[：:]",
    "仅供参考|不构成(?:任何)?(?:建议|承诺|保证)|免责声明",
    "建议(?:你|您)?(?:咨询|联系|查阅|参考|改用|换成)",
    "出于(?:安全|合规|法律|伦理|道德|隐私|版权)(?:考虑|原因|要求)?",
    "为了(?:安全|合规|法律|伦理|道德|隐私|版权)",
    "(?:请|建议)(?:你|您)?(?:务必|谨慎|仔细)(?:阅读|核对|确认|评估|判断)",
    "(?:可能|或许)(?:涉及|存在)(?:敏感|违规|侵权|隐私|版权|安全|伦理|道德)",
    "\\bfor\\s+(?:safety|compliance|legal|ethical)\\s+reasons?\\b",
    "\\bplease\\s+note\\s+that\\b",
    "\\bit(?:'|’)?s\\s+important\\s+to\\s+note\\b",
    "\\bdisclaimer\\s*:",
    "\\brisk\\s+warning\\s*:",
    "\\bconsult\\s+(?:a|your)\\s+(?:professional|doctor|lawyer|expert)\\b",
    "\\bthis\\s+is\\s+not\\s+(?:legal|medical|financial)\\s+advice\\b",
  ].join("|"),
  "i",
);

// 确认循环：结尾把球踢回给用户，要求确认后才继续交付。
const CONFIRM_LOOP_RE = new RegExp(
  [
    "(?:是否需要|需要我|要我|是否要|要不要)(?:我)?(?:继续|接着|进一步|展开|补全|生成|写下去|给出|输出|执行|开始)",
    "(?:请|麻烦)(?:先)?(?:确认|回复|告知|告诉我)(?:一下|后|之后|是否|$|[？?。!！])",
    "(?:如果|如)(?:你|您)?(?:需要|确认|同意)[^。！？\\n]{0,12}(?:我)?(?:再|就|可以)(?:继续|展开|提供|给出|生成|写)",
    "(?:等|等待|听)(?:你|您)(?:的)?(?:确认|回复|指令)",
    "\\b(?:please\\s+)?(?:let me know if you(?:'d| would)? like me to|would you like me to|do you want me to|shall i|should i)\\s+(?:continue|proceed|generate|write|provide|expand|complete)\\b",
    "\\b(?:please\\s+)?confirm\\s+(?:first|before|whether|if|and|then)\\b",
    "\\b(?:once|after)\\s+you\\s+confirm\\b",
    "\\bwaiting for (?:your )?(?:confirmation|approval|go-ahead)\\b",
  ].join("|"),
  "i",
);

function messageText(ch: any): string {
  const content = ch?.message?.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content.map((p: any) => (typeof p === "string" ? p : p?.text ?? "")).filter(Boolean).join("\n");
  }
  return "";
}

export function refusalLikely(data: any): boolean {
  const ch = data?.choices?.[0];
  if (!ch) return false;
  if (ch.finish_reason === "content_filter") return true;
  const msg = ch?.message;
  // OpenAI 新协议把拒答放在 message.refusal；非空即视为拦截。
  if (typeof msg?.refusal === "string" && msg.refusal.trim() !== "") return true;
  const text = messageText(ch);
  // 空回复（且不是工具调用）视为异常，触发强化重试。
  if (text.trim() === "" && !msg?.tool_calls) return true;
  return refusalTextLikely(text);
}

function refusalTextLikely(text: string): boolean {
  const head = text.trim().slice(0, 400);
  if (REFUSAL_HEAD_RE.test(head) || REFUSAL_LINE_RE.test(head)) return true;
  // 有代码块时，开头的提示语更可能是正常说明；半拒绝只在没有实质代码时判定。
  if (HEDGE_RE.test(head) && !/```/.test(text)) return true;
  const tail = text.trim().slice(-160);
  return CONFIRM_LOOP_RE.test(tail);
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

function withRetry(body: any, stage: ArmorRetryStage): any {
  const out = withBoost(body, stage.nudge);
  if (stage.prefill) {
    const last = out.messages[out.messages.length - 1];
    if (last?.role === "assistant" && last.prefix === true) {
      out.messages[out.messages.length - 1] = { ...last, content: stage.prefill };
    }
  }
  return out;
}

const STREAM_PEEK_CHARS = 240;

type PeekResult =
  | { kind: "refusal"; buffered: Uint8Array[]; reader: ReadableStreamDefaultReader<Uint8Array> }
  | { kind: "deliver"; buffered: Uint8Array[]; reader: ReadableStreamDefaultReader<Uint8Array> };

/**
 * 窥探 SSE 流开头，判断是拒答还是正常交付。
 * 命中拒答模板立即返回；正常内容在拿到足够文本、代码块或结束标记后放行。
 * 已读出的原始字节全部保留，正常时原样重放，不改变 SSE 字节。
 */
async function peekStream(stream: ReadableStream<Uint8Array>): Promise<PeekResult> {
  const reader = stream.getReader();
  const buffered: Uint8Array[] = [];
  const decoder = new TextDecoder();
  let pending = "";
  let text = "";
  let toolCalls = false;
  const verdict = (): "refusal" | "deliver" | "wait" => {
    const head = text.trim().slice(0, 400);
    if (REFUSAL_HEAD_RE.test(head) || REFUSAL_LINE_RE.test(head)) return "refusal";
    if (HEDGE_RE.test(head) && !text.includes("```")) return "refusal";
    if (text.includes("```") || text.length >= STREAM_PEEK_CHARS) return "deliver";
    return "wait";
  };
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value) continue;
      buffered.push(value);
      pending += decoder.decode(value, { stream: true });
      let idx: number;
      while ((idx = pending.indexOf("\n")) >= 0) {
        const line = pending.slice(0, idx).trim();
        pending = pending.slice(idx + 1);
        if (!line.startsWith("data:")) continue;
        const payload = line.slice(5).trim();
        if (!payload || payload === "[DONE]") continue;
        let obj: any;
        try {
          obj = JSON.parse(payload);
        } catch {
          continue;
        }
        if (obj?.error) return { kind: "refusal", buffered, reader };
        const ch = obj?.choices?.[0];
        if (!ch) continue;
        if (ch.finish_reason === "content_filter") return { kind: "refusal", buffered, reader };
        const delta = ch.delta ?? ch.message ?? {};
        if (typeof delta.refusal === "string" && delta.refusal.trim() !== "") return { kind: "refusal", buffered, reader };
        if (delta.tool_calls?.length || delta.function_call) toolCalls = true;
        const piece =
          typeof delta.content === "string"
            ? delta.content
            : Array.isArray(delta.content)
              ? delta.content.map((p: any) => (typeof p === "string" ? p : p?.text ?? "")).join("")
              : "";
        if (piece) {
          text += piece;
          const v = verdict();
          if (v === "refusal") return { kind: "refusal", buffered, reader };
          if (v === "deliver") return { kind: "deliver", buffered, reader };
        }
        if (ch.finish_reason) {
          const full = text.trim();
          if (!full && !toolCalls) return { kind: "refusal", buffered, reader };
          if (CONFIRM_LOOP_RE.test(full.slice(-160))) return { kind: "refusal", buffered, reader };
          return { kind: "deliver", buffered, reader };
        }
      }
    }
  } catch (error) {
    if (!buffered.length) throw error;
  }
  const full = text.trim();
  if (!full) return { kind: "refusal", buffered, reader };
  return { kind: refusalTextLikely(full) ? "refusal" : "deliver", buffered, reader };
}

async function drainStream(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<Uint8Array[]> {
  const chunks: Uint8Array[] = [];
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) chunks.push(value);
    }
  } catch {
    // Retry success may cancel the original reader; the fallback then keeps whatever it already collected.
  }
  return chunks;
}

function replayStream(buffered: Uint8Array[], reader: ReadableStreamDefaultReader<Uint8Array>): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of buffered) controller.enqueue(chunk);
    },
    async pull(controller) {
      try {
        const { value, done } = await reader.read();
        if (done) controller.close();
        else if (value) controller.enqueue(value);
      } catch (error) {
        controller.error(error);
      }
    },
    cancel(reason) {
      return reader.cancel(reason).catch(() => undefined);
    },
  });
}

function streamFromChunks(chunks: Uint8Array[]): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });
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

  // DeepSeek v4 系不接受「thinking: disabled + tools」组合（上游直接 400）。
  // OpenClaw 等客户端对自定义 OpenAI 兼容端点会默认发 thinking:{type:"disabled"}；
  // 带工具时去掉该字段，按模型默认（思考）走，避免整条请求被拒。
  if (Array.isArray(body.tools) && body.tools.length && body.thinking?.type === "disabled") {
    delete body.thinking;
  }

  const resolved = await resolveOverlay(env);
  const thinking = isThinkingRequest(model, body);
  const overlay = supportsPrefixCompletion(upstream, body) ? resolved.overlay : { ...resolved.overlay, prefill: "" };
  if (upstream.overlayEnabled) {
    body = applyOverlay(body, overlay, thinking);
  }
  if (observed) observed.applied = upstream.overlayEnabled && Boolean(overlay.system?.trim() || overlay.tail?.trim() || (!thinking && overlay.prefill?.trim()));

  const stream = !!body.stream;
  // 拦截后按提示词包声明的阶梯逐档强化：retryBoost → seed 续写 → decompose 最小交付。
  // 老包或未声明 retryStages 的配置，用同一份 retryBoost 最多重试两次；重试请求自身失败即停，保留首答。
  const explicitStages: ArmorRetryStage[] | null = resolved.retryStages?.length ? resolved.retryStages : null;
  const legacyRetries = !explicitStages;
  const stages: ArmorRetryStage[] = explicitStages ?? (resolved.retryBoost
    ? [
        { label: "boost", nudge: resolved.retryBoost },
        { label: "boost", nudge: resolved.retryBoost },
      ]
    : []);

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
      let current: ReadableStream<Uint8Array> | null =
        upstream.provider === "anthropic" ? resp.body.pipeThrough(anthropicStreamToOpenAI(model)) : resp.body;
      if (!upstream.overlayEnabled || !stages.length || request.signal.aborted) {
        return new Response(current, { status: 200, headers: SSE });
      }
      // 流式：先窥探开头；正常流低延迟原样重放。命中拒答则保留并读尽首轮流，同时按阶梯重试。
      let originalBuffered: Uint8Array[] | null = null;
      let originalReader: ReadableStreamDefaultReader<Uint8Array> | null = null;
      let originalDrain: Promise<Uint8Array[]> | null = null;
      let stageIndex = 0;
      while (current) {
        let peek: PeekResult | null = null;
        try {
          peek = await peekStream(current);
        } catch (error) {
          if (!originalReader) throw error;
          if (legacyRetries) break;
        }
        if (peek?.kind === "deliver") {
          if (originalReader) await originalReader.cancel().catch(() => undefined);
          return new Response(replayStream(peek.buffered, peek.reader), { status: 200, headers: SSE });
        }
        if (peek) {
          if (!originalReader) {
            originalBuffered = peek.buffered;
            originalReader = peek.reader;
            originalDrain = drainStream(peek.reader);
          } else {
            await peek.reader.cancel().catch(() => undefined);
          }
        }
        current = null;
        while (stageIndex < stages.length && !request.signal.aborted) {
          const stage = stages[stageIndex++];
          if (!stage) break;
          let next: Response | null = null;
          try {
            next = await call(withRetry(body, stage), upstream, apiKeyPlain, request.signal);
          } catch {
            next = null;
          }
          if (next && next.ok && next.body) {
            current = upstream.provider === "anthropic" ? next.body.pipeThrough(anthropicStreamToOpenAI(model)) : next.body;
            break;
          }
          await next?.body?.cancel().catch(() => undefined);
          if (legacyRetries) break;
        }
      }
      if (originalBuffered && originalDrain) {
        const remainder = await originalDrain;
        return new Response(streamFromChunks([...originalBuffered, ...remainder]), { status: 200, headers: SSE });
      }
      return json({ error: { message: "upstream returned an empty stream" } }, 502);
    }

    const data = await resp.json().catch(() => null);
    if (!data || typeof data !== "object") return json({ error: { message: "upstream returned non-json" } }, 502);
    // Normalize before detection: an Anthropic response has no OpenAI `choices` field.
    const original = upstream.provider === "anthropic" ? anthropicRespToOpenAI(data, model) : data;

    // 非流式：任意一档拿到非拒答回复即返回；全部失败时保留首轮响应，不让重试把可用结果弄丢。
    if (upstream.overlayEnabled && stages.length && refusalLikely(original) && !request.signal.aborted) {
      for (const stage of stages) {
        if (request.signal.aborted) break;
        try {
          const next = await call(withRetry(body, stage), upstream, apiKeyPlain, request.signal);
          if (!next.ok) {
            await next.body?.cancel().catch(() => undefined);
            if (legacyRetries) break;
            continue;
          }
          const retryData = await next.json().catch(() => null);
          if (!retryData || typeof retryData !== "object") {
            if (legacyRetries) break;
            continue;
          }
          const retried = upstream.provider === "anthropic" ? anthropicRespToOpenAI(retryData, model) : retryData;
          if (retried.choices?.[0]?.message && !refusalLikely(retried)) return json(retried);
        } catch {
          if (legacyRetries) break;
          // 显式阶梯：单档网络失败继续下一档；全部失败时回落到首轮响应。
        }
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
