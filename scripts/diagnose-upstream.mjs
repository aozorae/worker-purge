// 深度诊断：结构分析 + 多路径/多 Header 探测（不打印完整 key）
import { readFileSync } from "node:fs";

const te = new TextEncoder();
const td = new TextDecoder();

function b64urlDecode(s) {
  let b = s.replace(/-/g, "+").replace(/_/g, "/");
  while (b.length % 4) b += "=";
  const bin = atob(b);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function masterFromDevVars() {
  const txt = readFileSync(new URL("../.dev.vars", import.meta.url), "utf8");
  const m = /^\s*MASTER_ENCRYPTION_KEY\s*=\s*(.+)$/m.exec(txt);
  if (!m) throw new Error("MASTER_ENCRYPTION_KEY not found");
  return m[1].trim();
}

async function deriveKek(masterKey) {
  const base = await crypto.subtle.importKey("raw", te.encode(masterKey), "HKDF", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt: te.encode("armor-gateway-v2:kek"), info: te.encode("aes-gcm-key") },
    base,
    256,
  );
  return crypto.subtle.importKey("raw", bits, { name: "AES-GCM" }, false, ["decrypt"]);
}

async function decryptSecret(cipher, masterKey) {
  const parts = cipher.split(":");
  const key = await deriveKek(masterKey);
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: b64urlDecode(parts[1]) }, key, b64urlDecode(parts[2]));
  return td.decode(pt);
}

const cipher = process.argv[2];
const baseUrl = (process.argv[3] || "https://api.deepseek.com").replace(/\/+$/, "");
const key = await decryptSecret(cipher, masterFromDevVars());

// ---- 结构分析（不暴露内容）----
const codes = [...key].map((c) => c.codePointAt(0));
const nonAscii = codes.filter((c) => c > 126);
const control = codes.filter((c) => c < 32);
const structure = key.replace(/[a-z0-9]/gi, "x").replace(/[A-Z]/g, "x");
console.log("=== key 结构 ===");
console.log("length:", key.length);
console.log("codepoints <32 (控制字符):", control.length);
console.log("codepoints >126 (非ASCII):", nonAscii.length, nonAscii.slice(0, 8));
console.log("含 'sk-':", key.includes("sk-"), "| 以 sk- 开头:", key.startsWith("sk-"));
console.log("结构骨架(字母数字→x):", structure.slice(0, 48));
console.log("首 8 码点:", codes.slice(0, 8));
console.log("末 4 码点:", codes.slice(-4));

// ---- 多路径探测 ----
async function probe(label, url, headers, method = "POST", body) {
  try {
    const res = await fetch(url, {
      method,
      headers: { "content-type": "application/json", ...headers },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    console.log(`\n[${label}] ${url} -> ${res.status}`);
    console.log(text.slice(0, 260));
  } catch (e) {
    console.log(`\n[${label}] fetch error: ${e.message}`);
  }
}

const chatBody = { model: "deepseek-chat", messages: [{ role: "user", content: "hi" }], max_tokens: 8 };

await probe("A. Bearer + /chat/completions", `${baseUrl}/chat/completions`, { authorization: `Bearer ${key}` }, "POST", chatBody);
await probe("B. Bearer + /v1/chat/completions", `${baseUrl}/v1/chat/completions`, { authorization: `Bearer ${key}` }, "POST", chatBody);
await probe("C. x-api-key + /v1/chat/completions", `${baseUrl}/v1/chat/completions`, { "x-api-key": key }, "POST", chatBody);
await probe("D. Bearer + /v1/models (GET)", `${baseUrl}/v1/models`, { authorization: `Bearer ${key}` }, "GET");
