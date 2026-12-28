import { describe, expect, it } from "vitest";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import { extractShapeFromRun } from "../../src/adapters/docx/docx-notes.js";
import { parsedDocx } from "./parsed-docx.js";

const box = (wrap: string, extra = "") =>
  `<wp:anchor distL="0" distR="0"><wp:positionH relativeFrom="column"><wp:posOffset>2540000</wp:posOffset></wp:positionH><wp:extent cx="1270000" cy="762000"/>${wrap}<wps:wsp><wps:spPr>${extra}</wps:spPr></wps:wsp></wp:anchor>`;
const text = Array.from({ length: 400 }, (_, i) => `w${i}`).join(" ");

describe("#2610 floating text boxes", () => {
  it("takes its position and lets text wrap around it", () => {
    for (const wrap of ["wrapSquare", "wrapTight", "wrapThrough"]) {
      const shape = extractShapeFromRun(box(`<wp:${wrap} wrapText="bothSides"/>`));
      const doc = parsedDocx([text]);
      if (shape) doc.blocks.unshift(shape);
      const [page] = layoutDocxDocument(doc).pages;
      expect([page?.shapes[0]?.x, page?.shapes[0]?.y]).toEqual([254, 54]);
      expect(page?.lines[0]?.y).toBe(54);
      expect(page?.lines.filter((line) => line.y === 54)).toHaveLength(2);
    }
  });

  it("reads the size from the drawing when only an extension has an a:ext", () => {
    const shape = extractShapeFromRun(
      box("<wp:wrapNone/>", '<a:extLst><a:ext uri="x"/></a:extLst>'),
    );
    expect([shape?.widthPt, shape?.heightPt]).toEqual([100, 60]);
  });
});
