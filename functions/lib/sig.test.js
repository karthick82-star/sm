import { describe, it, expect } from "vitest";
import { hmacHex, safeEqual } from "./sig.js";

describe("webhook signature helpers", () => {
  const body = JSON.stringify({ event: "payment.captured", payload: { payment: { entity: { id: "pay_123" } } } });
  it("accepts the correct signature", () => {
    expect(safeEqual(hmacHex("secret", body), hmacHex("secret", body))).toBe(true);
  });
  it("rejects a tampered body", () => {
    expect(safeEqual(hmacHex("secret", body), hmacHex("secret", body + " "))).toBe(false);
  });
  it("rejects a wrong secret", () => {
    expect(safeEqual(hmacHex("secret", body), hmacHex("other", body))).toBe(false);
  });
  it("rejects missing / wrong-length / non-string signatures without throwing", () => {
    expect(safeEqual("", hmacHex("secret", body))).toBe(false);
    expect(safeEqual(undefined, hmacHex("secret", body))).toBe(false);
    expect(safeEqual("abc", hmacHex("secret", body))).toBe(false);
  });
});
