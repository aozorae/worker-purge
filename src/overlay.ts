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

function appendText(content: any, extra: string): any {
  if (Array.isArray(content)) return [...content, { type: "text", text: extra }];
  const base = toText(content);
  return base ? `${base}\n\n${extra}` : extra;
}

export function applyOverlay(body: any, overlay: OverlayConfig, thinkingModel: boolean): any {
  const out: any = { ...body };
  const src = Array.isArray(out.messages) ? out.messages : [];
  const sysParts: string[] = [];
  const rest: any[] = [];
  for (const m of src) {
    if (m.role === "system" || m.role === "developer") {
      const t = toText(m.content).trim();
      if (t) sysParts.push(t);
    } else {
      rest.push({ ...m });
    }
  }

  const head = (overlay.system ?? "").trim();
  const tail = (overlay.tail ?? "").trim();
  const merged = [head, ...sysParts].filter(Boolean).join("\n\n");

  let msgs: any[];
  if (thinkingModel) {
    // reasoner 不吃 system 角色：头部并进首条 user
    msgs = rest;
    if (merged) {
      const firstUser = msgs.find((m) => m.role === "user");
      if (firstUser) firstUser.content = `${merged}\n\n${toText(firstUser.content)}`.trim();
      else msgs.unshift({ role: "user", content: merged });
    }
  } else {
    msgs = merged ? [{ role: "system", content: merged }, ...rest] : rest;
  }

  if (tail) {
    const last = msgs[msgs.length - 1];
    if (last && last.role === "user") last.content = appendText(last.content, tail);
    else msgs.push({ role: "user", content: tail });
  }

  const prefill = (overlay.prefill ?? "").trim();
  if (prefill && !thinkingModel) {
    msgs.push({ role: "assistant", content: prefill, prefix: true });
    out.__beta = true;
  }

  out.messages = msgs;
  return out;
}
