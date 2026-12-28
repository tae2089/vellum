import { describe, expect, it } from "vitest";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import type { DocxBlock } from "../../src/adapters/docx/docx-types.js";
import { parsedDocx } from "./parsed-docx.js";

function lay(textDirection: "btLr" | "tbRl") {
  const paragraphs = parsedDocx(["abc"]).blocks;
  const [p] = paragraphs;
  if (p?.kind === "paragraph" && p.runs[0]) p.runs[0].hyperlink = "https://example.com/v";
  const doc = parsedDocx([]);
  doc.blocks.push({
    kind: "table",
    colWidths: [100],
    rows: [[{ paragraphs, colSpan: 1, textDirection }]],
  } as unknown as DocxBlock);
  const [page] = layoutDocxDocument(doc).pages;
  if (!page) throw new Error("no page");
  const cell = page.cells[0];
  const spans = page.spans.map((span) => ({
    text: span.text,
    x: span.rect.left * page.width,
    y: span.rect.top * page.height,
    width: span.rect.width * page.width,
    height: span.rect.height * page.height,
  }));
  return { page, cell, spans };
}

describe("#2583 DOCX vertical cell text", () => {
  it("places each character where the rotated text is drawn", () => {
    for (const direction of ["tbRl", "btLr"] as const) {
      const { page, cell, spans } = lay(direction);
      expect(spans.map((s) => s.text)).toEqual(["a", "b", "c"]);
      expect(page.fullText.slice(page.spans[1]?.charStart, page.spans[1]?.charEnd)).toBe("b");
      for (const s of spans) {
        expect(s.height).toBeLessThan(s.width);
        expect(s.x).toBeGreaterThanOrEqual(cell?.x ?? Number.NaN);
        expect(s.x + s.width).toBeLessThanOrEqual((cell?.x ?? 0) + (cell?.width ?? 0) + 0.5);
      }
      const tops = spans.map((s) => s.y);
      const down = [...tops].sort((a, b) => a - b);
      expect(tops).toEqual(direction === "tbRl" ? down : down.reverse());
      // The link covers the whole rotated word.
      const [link] = page.links;
      expect((link?.rect.height ?? 0) * page.height).toBeGreaterThan(
        (link?.rect.width ?? 0) * page.width,
      );
    }
  });
});
