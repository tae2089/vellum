import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  assertSafeRenderDimensions,
  clampRenderDimensions,
  MAX_RENDER_PIXELS,
  MAX_RENDER_SIDE_PX,
} from "../src/worker/render-limits.js";

describe("render-limits & build pinning (#228, #229)", () => {
  it("clamps oversized pages proportionally within side and pixel caps", () => {
    const huge = clampRenderDimensions(20_000, 20_000);
    expect(huge.width).toBeLessThanOrEqual(MAX_RENDER_SIDE_PX);
    expect(huge.height).toBeLessThanOrEqual(MAX_RENDER_SIDE_PX);
    expect(huge.width * huge.height).toBeLessThanOrEqual(MAX_RENDER_PIXELS);
    expect(huge.scaleFactor).toBeLessThan(1);

    const normal = clampRenderDimensions(1200, 1600);
    expect(normal).toEqual({ width: 1200, height: 1600, scaleFactor: 1 });
  });

  it("rejects unsafe dimensions inside the worker", () => {
    expect(() => assertSafeRenderDimensions(20_000, 20_000)).toThrow(/safety limits/i);
    expect(() => assertSafeRenderDimensions(8192, 8192)).toThrow(/safety limits/i);
    expect(() => assertSafeRenderDimensions(1200, 1600)).not.toThrow();
  });

  it("pins PDFium version and verifies SHA-256 in native/build-wasm.sh", () => {
    const script = readFileSync(resolve(process.cwd(), "native/build-wasm.sh"), "utf8");
    expect(script).not.toContain("releases/latest");
    expect(script).toMatch(/PDFIUM_TAG="chromium\/\d+"/);
    expect(script).toMatch(/PDFIUM_SHA256="[0-9a-f]{64}"/);
    expect(script).toContain("verify_sha256");
  });
});
