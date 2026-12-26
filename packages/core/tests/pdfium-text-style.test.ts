import { describe, expect, it, vi } from "vitest";
import { copyTextStyle, type PdfiumTextStyleBindings } from "../src/worker/pdfium-text-style.js";
import type { PdfiumModule } from "../src/worker/pdfium-types.js";

const source = 11;
const target = 12;
const scratch = 32;
type Rgba = [number, number, number, number];
type Style = { fill: Rgba; stroke: Rgba; mode: number };

function fixture(mode = 2) {
  const original: Style = {
    fill: [0, 37, 219, 128],
    stroke: [246, 255, 19, 72],
    mode,
  };
  const replacement: Style = {
    fill: [0, 0, 0, 255],
    stroke: [0, 0, 0, 255],
    mode: 0,
  };
  const heap = new Uint8Array(128);
  const channels = new Uint32Array(heap.buffer);
  function object(handle: number) {
    if (handle === source) return original;
    if (handle === target) return replacement;
    throw new Error("Unexpected text object");
  }
  function getter(key: "fill" | "stroke") {
    return vi.fn((handle: number, r: number, g: number, b: number, a: number) => {
      const color = object(handle)[key];
      channels[r >> 2] = color[0];
      channels[g >> 2] = color[1];
      channels[b >> 2] = color[2];
      channels[a >> 2] = color[3];
      return 1;
    });
  }
  function setter(key: "fill" | "stroke") {
    return vi.fn((handle: number, ...color: Rgba) => {
      object(handle)[key] = color;
      return 1;
    });
  }
  // biome-ignore-start lint/style/useNamingConvention: External PDFium C ABI symbols
  const bindings = {
    HEAPU8: heap,
    _malloc: vi.fn(() => scratch),
    _free: vi.fn(),
    _FPDFPageObj_GetFillColor: getter("fill"),
    _FPDFPageObj_GetStrokeColor: getter("stroke"),
    _FPDFPageObj_SetFillColor: setter("fill"),
    _FPDFPageObj_SetStrokeColor: setter("stroke"),
    _FPDFTextObj_GetTextRenderMode: vi.fn((handle: number) => object(handle).mode),
    _FPDFTextObj_SetTextRenderMode: vi.fn((handle: number, value: number) => {
      object(handle).mode = value;
      return 1;
    }),
  } satisfies Partial<PdfiumModule> & Required<PdfiumTextStyleBindings>;
  // biome-ignore-end lint/style/useNamingConvention: External PDFium C ABI symbols
  const pdfium = bindings as unknown as PdfiumModule & PdfiumTextStyleBindings;
  return { original, replacement, bindings, copy: () => copyTextStyle(pdfium, source, target) };
}

const setters = [
  "_FPDFPageObj_SetFillColor",
  "_FPDFPageObj_SetStrokeColor",
  "_FPDFTextObj_SetTextRenderMode",
] as const;
const colorGetters = ["_FPDFPageObj_GetFillColor", "_FPDFPageObj_GetStrokeColor"] as const;
const methods = [...colorGetters, ...setters, "_FPDFTextObj_GetTextRenderMode"] as const;

describe("PDFium fallback text style (#1422)", () => {
  it.each([0, 1, 2, 3, 4, 5, 6, 7])("preserves both RGBA colors and mode %i", (mode) => {
    const { original, replacement, bindings, copy } = fixture(mode);
    const expected = structuredClone(original);
    expect(copy()).toBe(true);
    expect(original).toEqual(expected);
    expect(replacement).toEqual(expected);
    expect(bindings._malloc).toHaveBeenCalledExactlyOnceWith(16);
    expect(bindings._free).toHaveBeenCalledExactlyOnceWith(scratch);
  });

  it.each(methods)("declines a module without %s before changing the replacement", (name) => {
    const { replacement, bindings, copy } = fixture();
    const previous = structuredClone(replacement);
    Reflect.deleteProperty(bindings, name);
    expect(copy()).toBe(false);
    expect(replacement).toEqual(previous);
    expect(bindings._malloc).not.toHaveBeenCalled();
  });

  it.each([...colorGetters, ...setters])("handles failure reported by %s", (name) => {
    const { bindings, copy } = fixture();
    bindings[name].mockReturnValueOnce(0);
    expect(copy()).toBe(false);
    expect(bindings._free).toHaveBeenCalledExactlyOnceWith(scratch);
  });

  it.each(setters)("catches a successful %s that did not update the replacement", (name) => {
    const { bindings, copy } = fixture();
    bindings[name].mockReturnValueOnce(1);
    expect(copy()).toBe(false);
    expect(bindings._free).toHaveBeenCalledExactlyOnceWith(scratch);
  });

  it.each([-1, 8, 2.5])("rejects unsupported render mode %s", (mode) => {
    const { bindings, copy } = fixture(mode);
    expect(copy()).toBe(false);
    for (const method of setters) expect(bindings[method]).not.toHaveBeenCalled();
  });

  it("rejects an incomplete or out-of-range 32-bit channel even when the getter succeeds", () => {
    const { original, bindings, copy } = fixture();
    bindings._FPDFPageObj_GetStrokeColor.mockReturnValueOnce(1);
    expect(copy()).toBe(false);
    original.stroke[3] = 256;
    expect(copy()).toBe(false);
    expect(bindings._FPDFPageObj_SetFillColor).not.toHaveBeenCalled();
    expect(bindings._free).toHaveBeenCalledTimes(2);
  });

  it("checks alpha independently of RGB when reading the replacement back", () => {
    const { replacement, bindings, copy } = fixture();
    bindings._FPDFPageObj_SetStrokeColor.mockImplementationOnce((_handle, r, g, b) => {
      replacement.stroke = [r, g, b, 255];
      return 1;
    });
    expect(copy()).toBe(false);
    expect(bindings._free).toHaveBeenCalledExactlyOnceWith(scratch);
  });

  it("cleans up exceptions and allocation failures before a successful retry", () => {
    const { bindings, copy } = fixture();
    bindings._malloc.mockReturnValueOnce(0);
    expect(copy()).toBe(false);
    expect(bindings._free).not.toHaveBeenCalled();
    bindings._FPDFTextObj_SetTextRenderMode.mockImplementationOnce(() => {
      throw new Error("Mock write failed");
    });
    expect(copy()).toBe(false);
    expect(bindings._free).toHaveBeenCalledExactlyOnceWith(scratch);
    expect(copy()).toBe(true);
    expect(bindings._free).toHaveBeenCalledTimes(2);
  });
});
