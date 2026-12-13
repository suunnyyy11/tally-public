import { describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import { decryptToken, encryptToken } from "../../src/lib/crypto/token";

const key = randomBytes(32).toString("base64");

describe("token crypto", () => {
  it("round-trips", () => {
    const enc = encryptToken("1//refresh-token-abc", key);
    expect(enc).toMatch(/^v1:[^:]+:[^:]+:[^:]+$/);
    expect(decryptToken(enc, key)).toBe("1//refresh-token-abc");
  });

  it("produces different ciphertext for the same text", () => {
    expect(encryptToken("same", key)).not.toBe(encryptToken("same", key));
  });

  it("throws on tampered ciphertext", () => {
    const parts = encryptToken("secret", key).split(":");
    const ct = Buffer.from(parts[3], "base64");
    ct[0] ^= 1;
    parts[3] = ct.toString("base64");
    expect(() => decryptToken(parts.join(":"), key)).toThrow();
  });

  it("throws on a tampered auth tag", () => {
    const parts = encryptToken("secret", key).split(":");
    const tag = Buffer.from(parts[2], "base64");
    tag[0] ^= 1;
    parts[2] = tag.toString("base64");
    expect(() => decryptToken(parts.join(":"), key)).toThrow();
  });

  it("throws on wrong key and malformed input", () => {
    const enc = encryptToken("secret", key);
    expect(() => decryptToken(enc, randomBytes(32).toString("base64"))).toThrow();
    expect(() => decryptToken("garbage", key)).toThrow();
    expect(() => decryptToken("v2:a:b:c", key)).toThrow();
  });

  it("throws when the key is not 32 bytes", () => {
    const short = randomBytes(16).toString("base64");
    expect(() => encryptToken("x", short)).toThrow(/32 bytes/);
    expect(() => decryptToken(encryptToken("x", key), short)).toThrow(/32 bytes/);
  });
});
