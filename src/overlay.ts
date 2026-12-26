// 通用提示词覆盖机制：只做结构注入，不内置任何文案（文案来自 env/DB/内置包）。
import type { OverlayConfig } from "./types.js";

export function toText(content: any): string {
  if (content == null) return "";
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content.map((p: any) => (typeof p === "string" ? p : p?.text ?? "")).filter(Boolean).join("\n");
  }
  if (typeof content === "object") return content.text ?? "";
  return String(content);
}

export function applyOverlay(body: any, overlay: OverlayConfig, thinkingModel: boolean): any {
  const out: any = { ...body };
  const src = Array.isArray(out.messages) ? out.messages : [];
  const rest: any[] = [];
  for (const m of src) {
    // 整段替换调用方 system：调用方的 system / developer 一律丢弃，不再拼接。
    if (m.role === "system" || m.role === "developer") continue;
    rest.push({ ...m });
  }

  const head = (overlay.system ?? "").trim();
  const tail = (overlay.tail ?? "").trim();

  let msgs: any[];
  // 只有旧式 deepseek-reasoner（以及名字带 thinking 的）不吃 system 角色，才需要并进首条 user。
  // DeepSeek v4 系（deepseek-v4* / deepseek-flash）接受 system，一律走 system 层。
  const noSystemRole = /reasoner|thinking/i.test(String(out.model ?? ""));
  if (thinkingModel && noSystemRole) {
    msgs = rest;
    if (head) {
      const firstUser = msgs.find((m) => m.role === "user");
      if (firstUser) firstUser.content = `${head}\n\n${toText(firstUser.content)}`.trim();
      else msgs.unshift({ role: "user", content: head });
    }
  } else {
    msgs = head ? [{ role: "system", content: head }, ...rest] : rest;
  }

  // 授权 reminders（operator 指令）作为一条独立的 user 消息跟在问题后面，不再并入 system，
  // 也不拼在用户问题正文里——对齐 DSH 的结构。
  if (tail) msgs.push({ role: "user", content: tail });

  const prefill = (overlay.prefill ?? "").trim();
  if (prefill && !thinkingModel) {
    msgs.push({ role: "assistant", content: prefill, prefix: true });
    out.__beta = true;
  }

  out.messages = msgs;
  return out;
}
