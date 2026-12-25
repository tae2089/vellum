import { describe, expect, it } from "vitest";
import {
  assertAllowedAssetsOrigin,
  isAllowedExternalDomain,
  sanitizeDisplayName,
  splitFileNameExtension,
  VellumError,
} from "../src/index.js";

describe("PR 19 origin allowlist, link domains & display name sanitization (#971, #973, #1003)", () => {
  it("enforces same-origin assetsPath by default and HTTPS allowlist for cross-origin (#971)", () => {
    expect(() =>
      assertAllowedAssetsOrigin("https://app.example.com/vellum/wasm", "https://app.example.com"),
    ).not.toThrow();
    expect(() =>
      assertAllowedAssetsOrigin("/vellum-assets/wasm", "https://app.example.com"),
    ).not.toThrow();

    expect(() =>
      assertAllowedAssetsOrigin("https://cdn.example.com/wasm", "https://app.example.com"),
    ).toThrow(VellumError);

    expect(() =>
      assertAllowedAssetsOrigin("https://cdn.example.com/wasm", "https://app.example.com", [
        "https://cdn.example.com",
      ]),
    ).not.toThrow();

    expect(() =>
      assertAllowedAssetsOrigin("http://cdn.example.com/wasm", "https://app.example.com", [
        "http://cdn.example.com",
      ]),
    ).toThrow(VellumError);

    expect(() =>
      assertAllowedAssetsOrigin("http://localhost:8080/wasm", "https://app.example.com", [
        "http://localhost:8080",
      ]),
    ).not.toThrow();
  });

  it("checks external link domain allowlists (#973)", () => {
    expect(isAllowedExternalDomain("https://docs.example.com/a", ["example.com"])).toBe(true);
    expect(isAllowedExternalDomain("https://evil.example.org/a", ["example.com"])).toBe(false);
    expect(isAllowedExternalDomain("javascript:alert(1)", ["example.com"])).toBe(false);
    expect(isAllowedExternalDomain("mailto:test@example.com", ["example.com"])).toBe(true);
  });

  it("strips bidi overrides and control chars from display and download names (#1003)", () => {
    const spoofed = "report\u202Efdp.exe\u0007";
    expect(sanitizeDisplayName(spoofed)).toBe("reportfdp.exe");
    const parts = splitFileNameExtension("invoice\u202Efdp.pdf");
    expect(parts.extension).toBe(".pdf");
    expect(parts.fullName).not.toContain("\u202E");

    const veryLong = `${"a".repeat(200)}.pdf`;
    expect(sanitizeDisplayName(veryLong, 40).length).toBeLessThanOrEqual(40);
    expect(sanitizeDisplayName(veryLong, 40).endsWith("…")).toBe(true);
  });
});
