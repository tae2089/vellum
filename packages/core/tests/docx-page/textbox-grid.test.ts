import { describe, expect, it } from "vitest";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import { parseTextbox } from "../../src/adapters/docx/docx-page/textbox.js";
import { parsedDocx } from "./parsed-docx.js";

/** The distance between the two lines of a box on a 40pt line grid. */
function pitch(heightPt: number, pPr = "", autoFit = "") {
  const p = `<w:p><w:pPr>${pPr}</w:pPr><w:r><w:t>row</w:t></w:r></w:p>`;
  const textbox = parseTextbox(
    `<wps:txbx><w:txbxContent>${p}${p}</w:txbxContent></wps:txbx><wps:bodyPr>${autoFit}</wps:bodyPr>`,
  );
  const shape = { kind: "shape", shapeType: "rect", widthPt: 100, heightPt, textbox };
  const doc = parsedDocx([""], { blocks: [shape as never] });
  doc.pageSetup = { ...doc.pageSetup, linePitch: 40 } as typeof doc.pageSetup;
  const [first, second] = layoutDocxDocument(doc).pages[0]?.shapes[0]?.lines ?? [];
  return (second?.y ?? 0) - (first?.y ?? 0);
}

describe("#3427 text box lines on the document grid", () => {
  it("takes a grid row for each line", () => {
    expect(pitch(120)).toBeCloseTo(40);
    expect(pitch(30, "", "<a:spAutoFit/>")).toBeCloseTo(40);
  });

  // Off the grid, or where the rows would not fit a fixed box, lines stay as they were.
  it("keeps the natural pitch otherwise", () => {
    expect(pitch(120, '<w:snapToGrid w:val="0"/>')).toBeLessThan(20);
    expect(pitch(50)).toBeLessThan(20);
  });
});
