import { describe, expect, it } from "vitest";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import { parseDocxTable } from "../../src/adapters/docx/docx-table-parser.js";
import { parsedDocx } from "./parsed-docx.js";

const texts = (count: number) => Array.from({ length: count }, (_, i) => `row${i}`);

/** A two-column document; `left` counts what starts in the first column. */
function columns(count: number, setup: Record<string, unknown> = {}, shading = false) {
  const doc = parsedDocx(texts(count));
  doc.pageSetup = { ...doc.pageSetup, columnCount: 2, columnGap: 20, ...setup };
  const [first] = doc.blocks;
  if (shading && first?.kind === "paragraph") first.shading = "#dbeafe";
  return split(layoutDocxDocument(doc).pages);
}

function split(pages: ReturnType<typeof layoutDocxDocument>["pages"]) {
  const lines = pages[0]?.lines ?? [];
  const cells = pages[0]?.cells ?? [];
  const items = cells.length ? cells : lines;
  const first = Math.min(...items.map((item) => item.x));
  const left = items.filter((item) => item.x < first + 1).length;
  return { pages: pages.length, left, right: items.length - left };
}

describe("#3424 shaded paragraphs and long tables in columns", () => {
  it("shares a section with a shaded paragraph", () => {
    const { left, right } = columns(8, {}, true);
    expect([left, right]).toEqual([4, 4]);
  });

  it("splits a long table by rows", () => {
    const rows = texts(12)
      .map((t) => `<w:tr><w:tc><w:p><w:r><w:t>${t}</w:t></w:r></w:p></w:tc></w:tr>`)
      .join("");
    const table = parseDocxTable(
      `<w:tbl>${rows}</w:tbl>`,
      (xml) => parsedDocx([/<w:t>([^<]*)/.exec(xml)?.[1] ?? ""]).blocks,
    );
    const doc = parsedDocx([], { blocks: [table] });
    doc.pageSetup = { ...doc.pageSetup, columnCount: 2, columnGap: 20 };
    const { pages, left, right } = split(layoutDocxDocument(doc).pages);
    expect(pages).toBe(1);
    expect(Math.abs(left - right)).toBeLessThanOrEqual(2);
  });
});
