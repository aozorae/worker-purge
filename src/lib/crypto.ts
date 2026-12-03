// 加密工具：AES-GCM + HKDF + PBKDF2 + 时序安全比较。零 npm 依赖。
const te = new TextEncoder();
const td = new TextDecoder();
const MAX_COMPARE_BYTES = 1024;
const MIN_SECRET_BYTES = 32;

function bufToHex(buf: ArrayBuffer | Uint8Array): string {
  const u = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = "";
  for (const b of u) s += b.toString(16).padStart(2, "0");
  return s;
}

export function randomHex(bytes: number): string {
  const arr = new Uint8Array(bytes);
  crypto.getRandomValues(arr);
  return bufToHex(arr);
}

export async function sha256Hex(input: string): Promise<string> {
  return bufToHex(await crypto.subtle.digest("SHA-256", te.encode(input)));
}

export async function hmacSha256Hex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", te.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return bufToHex(await crypto.subtle.sign("HMAC", key, te.encode(message)));
}

export function b64urlEncode(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function b64urlDecode(s: string): Uint8Array {
  let b = s.replace(/-/g, "+").replace(/_/g, "/");
  while (b.length % 4) b += "=";
  const bin = atob(b);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** 固定迭代次数比较，长度差计入 diff；超长输入直接判不等，避免比较被截断。 */
export function timingSafeEqualStr(a: string, b: string): boolean {
  const aa = te.encode(a);
  const bb = te.encode(b);
  if (aa.length > MAX_COMPARE_BYTES || bb.length > MAX_COMPARE_BYTES) return false;
  let diff = aa.length ^ bb.length;
  for (let i = 0; i < MAX_COMPARE_BYTES; i++) diff |= (aa[i] ?? 0) ^ (bb[i] ?? 0);
  return diff === 0;
}

/** 强密钥校验：缺失或短于 32 字节一律抛错（fail-closed）。 */
export function assertStrongSecret(value: string | undefined, name: string): string {
  if (typeof value !== "string" || te.encode(value).byteLength < MIN_SECRET_BYTES) {
    throw new Error(`${name} is missing or too short (need >= 32 bytes)`);
  }
  return value;
}

// KEK 缓存：只保留当前 masterKey 派生出的一个 KEK，避免历史主密钥长期驻留内存
let kekCache: { id: string; key: CryptoKey } | undefined;

async function deriveKek(masterKey: string): Promise<CryptoKey> {
  assertStrongSecret(masterKey, "MASTER_ENCRYPTION_KEY");
  const id = await sha256Hex(masterKey);
  if (kekCache && kekCache.id === id) return kekCache.key;

  const base = await crypto.subtle.importKey("raw", te.encode(masterKey), "HKDF", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt: te.encode("armor-gateway-v2:kek"), info: te.encode("aes-gcm-key") },
    base,
    256,
  );
  const key = await crypto.subtle.importKey("raw", bits, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
  kekCache = { id, key };
  return key;
}

export async function encryptSecret(plain: string, masterKey: string): Promise<string> {
  const key = await deriveKek(masterKey);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, te.encode(plain));
  return `v1:${b64urlEncode(iv)}:${b64urlEncode(new Uint8Array(ct))}`;
}

export async function decryptSecret(cipher: string, masterKey: string): Promise<string> {
  const parts = cipher.split(":");
  if (parts.length !== 3 || parts[0] !== "v1") throw new Error("bad cipher format");
  const key = await deriveKek(masterKey);
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: b64urlDecode(parts[1]!) }, key, b64urlDecode(parts[2]!));
  return td.decode(pt);
}

export async function hashPassword(password: string, salt: string): Promise<string> {
  const base = await crypto.subtle.importKey("raw", te.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt: te.encode(salt), iterations: 100000, hash: "SHA-256" },
    base,
    256,
  );
  return `pbkdf2_sha256$100000$${salt}$${bufToHex(bits)}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split("$");
  if (parts.length !== 4 || parts[0] !== "pbkdf2_sha256") return false;
  const salt = parts[2]!;
  const expectedHex = parts[3]!;
  const recomputed = await hashPassword(password, salt);
  return timingSafeEqualStr(expectedHex, recomputed.split("$")[3]!);
}
