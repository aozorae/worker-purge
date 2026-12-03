import { describe, it, expect } from "vitest";
import {
  encryptSecret,
  decryptSecret,
  hashPassword,
  verifyPassword,
  sha256Hex,
  timingSafeEqualStr,
  randomHex,
} from "../src/lib/crypto.js";

describe("crypto", () => {
  it("sha256 已知向量", async () => {
    expect(await sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });

  it("AES-GCM 加解密往返", async () => {
    const master = "k".repeat(32);
    const enc = await encryptSecret("sk-secret-1234", master);
    expect(enc.startsWith("v1:")).toBe(true);
    expect(await decryptSecret(enc, master)).toBe("sk-secret-1234");
  });

  it("错误主密钥解密失败", async () => {
    const enc = await encryptSecret("x", "a".repeat(32));
    await expect(decryptSecret(enc, "b".repeat(32))).rejects.toThrow();
  });

  it("篡改密文解密失败", async () => {
    const master = "m".repeat(32);
    const enc = await encryptSecret("secret", master);
    const parts = enc.split(":");
    const tampered = `${parts[0]}:${parts[1]}:${parts[2]!.slice(0, -2)}AA`;
    await expect(decryptSecret(tampered, master)).rejects.toThrow();
  });

  it("口令哈希与校验", async () => {
    const h = await hashPassword("pw", "salt");
    expect(h.startsWith("pbkdf2_sha256$100000$")).toBe(true);
    expect(await verifyPassword("pw", h)).toBe(true);
    expect(await verifyPassword("nope", h)).toBe(false);
  });

  it("时序安全比较", () => {
    expect(timingSafeEqualStr("abc", "abc")).toBe(true);
    expect(timingSafeEqualStr("abc", "abd")).toBe(false);
    expect(timingSafeEqualStr("abc", "ab")).toBe(false);
  });

  it("randomHex 长度", () => {
    expect(randomHex(16)).toHaveLength(32);
    expect(randomHex(12)).toHaveLength(24);
  });
});
