import { describe, expect, it } from "vitest";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import { createEmptyDocxPage } from "../../src/adapters/docx/docx-layout-extras.js";
import { parseDocxArchive } from "../../src/adapters/docx/docx-parser.js";
import { buildStoredZip } from "../../src/adapters/docx/docx-serializer.js";
import { restoreInkOverDrawings } from "../../src/adapters/docx/docx-table/ink-behind.js";

const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';

/** One lit line and one authored white line on a page with a drawing over both. */
async function colors(drawing: { behind?: boolean; fill?: string }, at = 0) {
  const part = (name: string, xml: string) => ({ name, data: new TextEncoder().encode(xml) });
  const doc = await parseDocxArchive(
    buildStoredZip([
      part(
        "word/document.xml",
        `<w:document ${NS}><w:background w:color="000000"/><w:body><w:p><w:r><w:t>auto</w:t></w:r></w:p><w:p><w:r><w:rPr><w:color w:val="FFFFFF"/></w:rPr><w:t>white</w:t></w:r></w:p></w:body></w:document>`,
      ),
      part("word/settings.xml", `<w:settings ${NS}><w:displayBackgroundShape/></w:settings>`),
    ]),
    "a.docx",
  );
  const lines = layoutDocxDocument(doc).pages[0]?.lines ?? [];
  const page = createEmptyDocxPage(0, 595, 842, doc.pageSetup);
  page.lines.push(...lines);
  page.shapes.push({ shapeType: "rect", x: at, y: at, width: 595, height: 842, ...drawing });
  restoreInkOverDrawings([page]);
  return lines.map((line) => line.runs[0]?.style.color);
}

describe("DOCX text over a drawing on a black page (#3442)", () => {
  it("is dark again over a light shape behind it, never a colour the author chose", async () => {
    expect(await colors({ behind: true, fill: "#ffffff" })).toEqual(["#111827", "#ffffff"]);
  });

  it("stays white over a dark shape, beside a shape, or with the shape in front", async () => {
    for (const laid of [
      colors({ behind: true, fill: "#101010" }),
      colors({ behind: true, fill: "#ffffff" }, 500),
      colors({ fill: "#ffffff" }),
      colors({ behind: true }),
    ])
      expect(await laid).toEqual(["#ffffff", "#ffffff"]);
  });
});
