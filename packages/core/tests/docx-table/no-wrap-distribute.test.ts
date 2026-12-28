import { describe, expect, it } from "vitest";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import { parseDocxArchive } from "../../src/adapters/docx/docx-parser.js";
import { buildStoredZip } from "../../src/adapters/docx/docx-serializer.js";

const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';

async function widths(jc: string, tcPr = "<w:noWrap/>") {
  const cell = (props: string, pPr: string, text: string) =>
    `<w:tc><w:tcPr>${props}</w:tcPr><w:p><w:pPr>${pPr}</w:pPr><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`;
  const xml = `<w:document ${NS}><w:body><w:tbl><w:tblGrid><w:gridCol w:w="1500"/><w:gridCol w:w="3000"/></w:tblGrid><w:tr>${cell(tcPr, `<w:jc w:val="${jc}"/>`, "합계")}${cell("", "", "옆 칸의 설명 글")}</w:tr></w:tbl></w:body></w:document>`;
  const bytes = buildStoredZip([
    { name: "word/document.xml", data: new TextEncoder().encode(xml) },
  ]);
  const page = layoutDocxDocument(await parseDocxArchive(bytes, "a.docx")).pages[0];
  return page?.cells.map((found) => Math.round(found.width));
}

describe("DOCX distributed text in a noWrap cell (#3445)", () => {
  it("is measured at its own width, so the columns stay", async () => {
    for (const jc of ["distribute", "both", "center", "right"])
      expect(await widths(jc)).toEqual([75, 150]);
  });

  it("is not squeezed away under tcFitText either", async () => {
    expect(await widths("distribute", "<w:tcFitText/>")).toEqual([75, 150]);
  });
});
