import { expect, test } from "vitest";
import { layoutDocxDocument } from "../src/adapters/docx/docx-layout.js";
import { parseDocxArchive } from "../src/adapters/docx/docx-parser.js";
import { buildStoredZip } from "../src/adapters/docx/docx-serializer.js";

const p = (value: string) => `<w:p><w:r><w:t>${value}</w:t></w:r></w:p>`;
test("DOCX nested table owns its borders, styles and text in document order #2420", async () => {
  const child = `<w:tbl><w:tblPr><w:jc w:val="center"/></w:tblPr><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:shd w:fill="FF0000"/></w:tcPr>${p("Left")}</w:tc><w:tc>${p("Right")}</w:tc></w:tr></w:tbl>`;
  const xml = `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl><w:tr><w:tc>${p("Before")}${child}${p("After")}</w:tc></w:tr></w:tbl></w:body></w:document>`;
  const doc = await parseDocxArchive(
    buildStoredZip([{ name: "word/document.xml", data: new TextEncoder().encode(xml) }]),
    "nested.docx",
  );
  const page = layoutDocxDocument(doc).pages[0];
  expect(page.fullText.match(/\w+/g)).toEqual(["Before", "Left", "Right", "After"]);
  expect(page.cells).toHaveLength(3);
  const [outer, left, right] = page.cells;
  expect(outer.shading).toBeUndefined();
  expect(outer.width).toBe(487);
  expect(outer.lines).toHaveLength(2);
  expect(left.shading).toBe("#ff0000");
  expect(left.lines).toHaveLength(1);
  expect(right.lines).toHaveLength(1);
  expect(left.x + left.width).toBe(right.x);
  expect(left.y).toBe(right.y);
  expect(left.y).toBeGreaterThan(outer.lines[0].y);
  expect(left.y + left.height).toBeLessThanOrEqual(outer.lines[1].y);
});
