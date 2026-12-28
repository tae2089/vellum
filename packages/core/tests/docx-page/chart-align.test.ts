import { describe, expect, it } from "vitest";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import type { DocxBlock } from "../../src/adapters/docx/docx-types.js";
import { parsedDocx } from "./parsed-docx.js";

const chart = (align?: "center" | "right"): DocxBlock => ({
  kind: "chart",
  chart: { type: "bar", series: [] },
  widthPt: 180,
  heightPt: 90,
  ...(align ? { align } : {}),
});

describe("#2867 inline chart alignment", () => {
  it("places the chart by its paragraph alignment", () => {
    const doc = parsedDocx([]);
    doc.blocks.push(chart(), chart("center"), chart("right"));
    const charts = layoutDocxDocument(doc).pages[0]?.charts ?? [];
    expect(charts.map((c) => c.x)).toEqual([54, 54 + (487 - 180) / 2, 54 + 487 - 180]);
  });
});
