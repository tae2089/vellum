import { describe, expect, it } from "vitest";
import {
  extractChartFromRun,
  extractImageFromRun,
  extractShapeFromRun,
} from "../../src/adapters/docx/docx-notes.js";

const rels = new Map([["img", { id: "img", target: "media/a.png", type: "image" }]]);
const drawing = (hidden: string, content: string) =>
  `<w:drawing><wp:inline><wp:docPr id="1" name="p" ${hidden}/>${content}</wp:inline></w:drawing>`;

describe("#2832 hidden drawings", () => {
  it("leaves out hidden pictures, shapes and charts", () => {
    for (const hidden of ['hidden="1"', 'hidden="true"']) {
      expect(extractImageFromRun(drawing(hidden, '<a:blip r:embed="img"/>'), rels)).toBeNull();
      expect(extractShapeFromRun(drawing(hidden, "<wps:wsp></wps:wsp>"))).toBeNull();
      expect(
        extractChartFromRun(drawing(hidden, '<c:chart r:id="c"/>'), rels, new Map()),
      ).toBeNull();
    }
    expect(
      extractImageFromRun(drawing('hidden="0"', '<a:blip r:embed="img"/>'), rels),
    ).not.toBeNull();
  });
});
