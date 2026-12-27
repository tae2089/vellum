import { describe, expect, it, vi } from "vitest";
import type { Annotation } from "../src/annotation-types.js";
import { importLegacyXfdf } from "../src/worker/annotation-import-legacy.js";
import type { VellumCoreModule } from "../src/worker/pdfium-types.js";

function note(index: number): Annotation {
  return {
    id: String(index),
    pageIndex: 0,
    author: null,
    createdAt: null,
    rect: { x: 0, y: 0, width: 0.1, height: 0.1 },
    color: { r: 0, g: 0, b: 0, a: 255 },
    kind: { type: "note", contents: "" },
  };
}

function stage(old: Annotation[], incoming: Annotation[], count = incoming.length) {
  const destroy = vi.fn();
  const parse = vi.fn(() => count);
  const commit = vi.fn();
  // biome-ignore-start lint/style/useNamingConvention: External Emscripten ABI
  const core = {
    HEAPU8: new Uint8Array(128),
    _malloc: () => 16,
    _free: vi.fn(),
    _vellum_rs_store_create: () => 2,
    _vellum_rs_store_destroy: destroy,
    _vellum_rs_store_import_xfdf: parse,
  } as unknown as VellumCoreModule;
  // biome-ignore-end lint/style/useNamingConvention: External Emscripten ABI
  const run = (replace = false) =>
    importLegacyXfdf(
      core,
      1,
      "<xfdf/>",
      replace,
      (_, handle) => (handle === 1 ? [...old] : incoming),
      commit,
    );
  return { run, destroy, parse, commit, core };
}

describe("legacy XFDF staging", () => {
  const full = Array.from({ length: 5000 }, (_, i) => note(i));
  it("rejects parse failures and excess imports before touching the live document", () => {
    for (const operation of [
      stage(full, [], -1),
      stage(full, [], 5001),
      stage(full, [note(0), note(5000)]),
      stage([], [...full, note(5000)], 5000),
    ]) {
      expect(() => operation.run()).toThrowError(
        expect.objectContaining({ code: "XFDF_IMPORT_FAILED" }),
      );
      expect(operation.parse).toHaveBeenCalledWith(2, 16);
      expect(operation.commit).not.toHaveBeenCalled();
      expect(operation.destroy).toHaveBeenCalledWith(2);
    }
  });
  it("replaces an existing id at the count boundary and validates the resulting list", () => {
    const updated = { ...note(0), author: "edit" };
    const op = stage(full, [updated]);
    expect(op.run()).toBe(1);
    const next = op.commit.mock.calls[0][2];
    expect(next).toHaveLength(5000);
    expect(next[0]).toEqual(updated);
    expect(op.destroy).toHaveBeenCalledWith(2);
  });
  it("counts both signature and stamp URL bytes for a merge, independent of source count", () => {
    const url = "data:image/png;base64,".padEnd(2 * 1024 * 1024, "A");
    const old = Array.from(
      { length: 10 },
      (_, i): Annotation => ({
        ...note(i),
        kind: { type: "signature", imageDataUrl: url },
      }),
    );
    const incoming: Annotation[] = [
      {
        ...note(10),
        kind: { type: "stamp", label: "OK", imageDataUrl: "data:image/png;base64,AAAA" },
      },
    ];
    const op = stage(old, incoming);
    expect(() => op.run()).toThrowError(expect.objectContaining({ code: "XFDF_IMPORT_FAILED" }));
    expect(op.commit).not.toHaveBeenCalled();
    expect(op.run(true)).toBe(1);
    expect(op.commit).toHaveBeenCalledWith(op.core, 1, incoming);
    expect(op.destroy).toHaveBeenCalledTimes(2);
  });
});
