import { expect, test } from "vitest";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import { parseDocxArchive } from "../../src/adapters/docx/docx-parser.js";
import { buildStoredZip } from "../../src/adapters/docx/docx-serializer.js";

test("#3363 cell paragraph gap stays inside the cell without moving its own border", async () => {
  const row = (text: string, gap: number) =>
    `<w:tr><w:tc><w:p><w:pPr><w:pBdr><w:top w:val="single" w:sz="8" w:space="${gap}" w:color="FF0000"/><w:bottom w:val="single" w:sz="8" w:space="${gap}" w:color="FF0000"/></w:pBdr></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p></w:tc></w:tr>`;
  const xml = `<w:document><w:body><w:tbl><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid>${row("Zero", 0)}${row("Space", 9)}</w:tbl></w:body></w:document>`;
  const bytes = buildStoredZip([
    { name: "word/document.xml", data: new TextEncoder().encode(xml) },
  ]);
  const page = layoutDocxDocument(await parseDocxArchive(bytes, "cell-borders.docx")).pages[0];
  const boxes =
    page?.cells.filter((cell) => cell.borders?.top?.color?.toLowerCase() === "#ff0000") ?? [];
  expect(boxes).toHaveLength(2);
  expect((boxes[1]?.height ?? 0) - (boxes[0]?.height ?? 0)).toBeCloseTo(18);
  const textInset = (i: number) => (boxes[i]?.lines[0]?.y ?? 0) - (boxes[i]?.y ?? 0);
  expect(textInset(1) - textInset(0)).toBeCloseTo(9);
  const outer =
    page?.cells.filter((cell) => cell.borders?.top?.color?.toLowerCase() !== "#ff0000") ?? [];
  expect(outer[0]?.x).toBe(outer[1]?.x);
  expect(outer[1]?.height ?? 0).toBeGreaterThanOrEqual(boxes[1]?.height ?? 0);
});
