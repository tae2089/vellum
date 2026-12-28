import { expect, test } from "vitest";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import { parseDocxArchive } from "../../src/adapters/docx/docx-parser.js";
import { buildStoredZip } from "../../src/adapters/docx/docx-serializer.js";

test("#3368 carries foreground patterns into body and cell boxes without changing solid fills", async () => {
  const style = '<w:pStyle w:val="Tint"/>';
  const pattern = '<w:shd w:val="pct25" w:color="C00000" w:fill="FFFF00"/>';
  const solid = '<w:shd w:val="clear" w:fill="FFFF00"/>';
  const row = (text: string, pPr: string) =>
    `<w:p><w:pPr>${pPr}</w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
  const table = `<w:tbl><w:tblGrid><w:gridCol w:w="6000"/></w:tblGrid><w:tr><w:tc><w:tcPr>${pattern}</w:tcPr>${row("Cell pattern", "")}</w:tc></w:tr></w:tbl>`;
  const xml = `<w:document><w:body>${row("Inherited", style)}${row("Solid only", `${style}${solid}`)}${table}</w:body></w:document>`;
  const styles = `<w:styles><w:style w:type="paragraph" w:styleId="Tint"><w:pPr>${pattern}</w:pPr></w:style></w:styles>`;
  const enc = new TextEncoder();
  const doc = await parseDocxArchive(
    buildStoredZip([
      { name: "word/document.xml", data: enc.encode(xml) },
      { name: "word/styles.xml", data: enc.encode(styles) },
    ]),
    "shading.docx",
  );
  const page = layoutDocxDocument(doc).pages[0];
  const foreground = { pattern: "pct25", color: "#c00000" };
  expect(page?.paraBoxes?.[0]).toMatchObject({ shading: "#ffff00", shadingPattern: foreground });
  expect(page?.paraBoxes?.[1]?.shading).toBe("#ffff00");
  expect(page?.paraBoxes?.[1]?.shadingPattern).toBeUndefined();
  expect(page?.cells[0]).toMatchObject({ shading: "#ffff00", shadingPattern: foreground });
});
