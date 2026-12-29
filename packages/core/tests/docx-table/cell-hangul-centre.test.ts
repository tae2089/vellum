import { describe, expect, it } from "vitest";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import { lineTextAscent } from "../../src/adapters/docx/docx-para/line-vertical.js";
import { buildStoredZip } from "../../src/adapters/docx/docx-serializer.js";
import { parseDocxArchive } from "../docx-test-parse.js";

const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';

/** Room above and below the letters of a one-line cell, in points, from the layout alone. */
async function room(text: string, font = "") {
  const rPr = font ? `<w:rFonts w:eastAsia="${font}" w:ascii="${font}" w:hAnsi="${font}"/>` : "";
  const xml = `<w:document ${NS}><w:body><w:tbl><w:tblGrid><w:gridCol w:w="3000"/></w:tblGrid><w:tr><w:tc><w:p><w:pPr><w:spacing w:before="0" w:after="0"/></w:pPr><w:r><w:rPr>${rPr}</w:rPr><w:t>${text}</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>`;
  const bytes = buildStoredZip([
    { name: "word/document.xml", data: new TextEncoder().encode(xml) },
  ]);
  const cell = layoutDocxDocument(await parseDocxArchive(bytes, "a.docx")).pages[0]?.cells[0];
  const line = cell?.lines[0];
  if (!cell || !line) throw new Error("no cell line");
  const size = line.runs[0]?.style.fontSize ?? 0;
  const baseline = line.y - cell.y + (line.baseline ?? lineTextAscent(line));
  return { above: baseline - size * 0.85, below: cell.height - baseline - size * 0.15 };
}

describe("text of a one-line DOCX cell sits in the middle (#2848, #3903)", () => {
  it.each(["HHHH", "표 글자"])("centers %s without a font of its own", async (text) => {
    const { above, below } = await room(text);
    expect(Math.abs(above - below)).toBeLessThan(1);
  });

  it("keeps the lower baseline Word gives Malgun Gothic", async () => {
    const { above, below } = await room("표 글자", "Malgun Gothic");
    expect(above).toBeGreaterThan(below + 1);
  });
});
