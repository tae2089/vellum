import { describe, expect, it } from "vitest";
import { extractHeaderFooterEntry } from "../../src/adapters/docx/docx-header-footer.js";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import { parsedDocx } from "../docx-page/parsed-docx.js";

const p = (text: string, pPr = "") => `<w:p>${pPr}<w:r><w:t>${text}</w:t></w:r></w:p>`;
const cell = (body: string, tcPr = "") => `<w:tc><w:tcPr>${tcPr}</w:tcPr>${body}</w:tc>`;
const table = (cells: string) =>
  `<w:tbl><w:tblGrid>${'<w:gridCol w:w="2000"/>'.repeat(3)}</w:tblGrid><w:tr>${cells}</w:tr></w:tbl>`;

function lay(xml: string) {
  const entry = extractHeaderFooterEntry(xml);
  const headers = { defaultText: entry.text, tabs: { default: entry.tabs ?? [] } };
  const [page] = layoutDocxDocument(parsedDocx(["body"], { headers })).pages;
  const left = page?.headerFooter?.[0]?.x ?? 0;
  const lines = page?.headerFooter ?? [];
  const runs = lines.flatMap((line) =>
    line.runs.map((run) => ({ ...run, y: line.y, right: run.x + run.width })),
  );
  const boxes = (page?.paraBoxes ?? []).map((box) => ({ ...box, x: box.x - left }));
  return { runs, boxes, run: (text: string) => runs.find((r) => r.text === text) };
}

describe("DOCX header table formatting #3430", () => {
  it("shades a merged cell across its columns", () => {
    const shaded = '<w:gridSpan w:val="2"/><w:shd w:val="clear" w:fill="FFCC00"/>';
    const { boxes, run } = lay(table(cell(p("wide"), shaded) + cell(p("next"))));
    expect(boxes.map((b) => [b.x, b.width, b.shading])).toEqual([
      [0, 200, "#ffcc00"],
      [200, 100, undefined],
    ]);
    expect(run("next")?.x).toBeCloseTo(205.4, 5);
  });

  it("uses cell margins and each paragraph's alignment and spacing", () => {
    const margins = '<w:tcMar><w:left w:w="200" w:type="dxa"/></w:tcMar>';
    const right = '<w:pPr><w:jc w:val="right"/><w:spacing w:before="240"/></w:pPr>';
    const { run } = lay(table(cell(p("top") + p("end", right), margins)));
    expect(run("top")?.x).toBeCloseTo(10, 5);
    expect(run("end")?.right).toBeCloseTo(100 - 5.4, 5);
    expect((run("end")?.y ?? 0) - (run("top")?.y ?? 0)).toBeGreaterThanOrEqual(24);
  });

  it("leaves a paragraph outside a table where it was", () => {
    const { run, boxes } = lay(p("plain"));
    expect(run("plain")?.x).toBe(0);
    expect(boxes).toEqual([]);
  });
});
