import { describe, expect, it } from "vitest";
import { collectOutline, MAX_OUTLINE_DEPTH } from "../src/worker/pdfium-outline.js";
import type { PdfiumModule } from "../src/worker/pdfium-types.js";

function makeMockPdfium(
  nodes: Record<number, { title: string; next?: number; child?: number; page?: number }>,
): PdfiumModule {
  const heap = new Uint8Array(1024);
  // biome-ignore-start lint/style/useNamingConvention: Mock PDFium C ABI symbols
  return {
    HEAPU8: heap,
    _malloc: () => 16,
    _free: () => undefined,
    _FPDFBookmark_GetTitle: (bm: number, ptr: number) => {
      const text = nodes[bm]?.title ?? "";
      const byteLen = (text.length + 1) * 2;
      if (ptr > 0) {
        for (let i = 0; i < text.length; i++) {
          const code = text.charCodeAt(i);
          heap[ptr + i * 2] = code & 0xff;
          heap[ptr + i * 2 + 1] = code >> 8;
        }
        heap[ptr + text.length * 2] = 0;
        heap[ptr + text.length * 2 + 1] = 0;
      }
      return byteLen;
    },
    _FPDFBookmark_GetDest: (doc: number, bm: number) =>
      doc && nodes[bm]?.page !== undefined ? bm : 0,
    _FPDFDest_GetDestPageIndex: (_doc: number, dest: number) => nodes[dest]?.page ?? -1,
    _FPDFBookmark_GetFirstChild: (_doc: number, bm: number) => nodes[bm]?.child ?? 0,
    _FPDFBookmark_GetNextSibling: (_doc: number, bm: number) => nodes[bm]?.next ?? 0,
  } as unknown as PdfiumModule;
  // biome-ignore-end lint/style/useNamingConvention: Mock PDFium C ABI symbols
}

describe("collectOutline cycle and depth guards (#224)", () => {
  it("terminates on sibling cycle A -> B -> A", () => {
    const pdfium = makeMockPdfium({
      1: { title: "A", next: 2, page: 0 },
      2: { title: "B", next: 1, page: 1 },
    });
    const outline = collectOutline(pdfium, 1, 1);
    expect(outline.map((i) => i.title)).toEqual(["A", "B"]);
  });

  it("terminates on child cycle A -> child B -> child A", () => {
    const pdfium = makeMockPdfium({
      1: { title: "Parent", child: 2, page: 0 },
      2: { title: "Child", child: 1, page: 1 },
    });
    const outline = collectOutline(pdfium, 1, 1);
    expect(outline).toHaveLength(1);
    expect(outline[0]?.children).toHaveLength(1);
    expect(outline[0]?.children[0]?.children).toEqual([]);
  });

  it("caps nesting depth at MAX_OUTLINE_DEPTH", () => {
    const nodes: Record<number, { title: string; child?: number; page?: number }> = {};
    for (let i = 1; i <= MAX_OUTLINE_DEPTH + 20; i++) {
      nodes[i] = { title: `L${i}`, child: i + 1, page: 0 };
    }
    const outline = collectOutline(makeMockPdfium(nodes), 1, 1);
    let depth = 0;
    let cur = outline;
    while (cur.length > 0) {
      depth += 1;
      cur = cur[0]?.children ?? [];
    }
    expect(depth).toBe(MAX_OUTLINE_DEPTH);
  });
});
