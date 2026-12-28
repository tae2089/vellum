import { describe, expect, it } from "vitest";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import { parseTextbox } from "../../src/adapters/docx/docx-page/textbox.js";
import { parseDocxTable } from "../../src/adapters/docx/docx-table-parser.js";
import { parsedDocx } from "./parsed-docx.js";

function stacked(text: string, heightPt = 160) {
  const textbox = parseTextbox(
    `<wps:txbx><w:txbxContent><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:txbxContent></wps:txbx><wps:bodyPr vert="wordArtVert"/>`,
  );
  const shape = {
    kind: "shape",
    shapeType: "rect",
    widthPt: 60,
    heightPt,
    textbox,
    vertical: true,
  };
  const page = layoutDocxDocument(parsedDocx([""], { blocks: [shape as never] })).pages[0];
  return { page, shape: page?.shapes[0] };
}

describe("#3544 stacked letters of a text box", () => {
  it("stands one letter under the other and reads as a word", () => {
    const { page, shape } = stacked("가나다");
    const ys = shape?.lines?.map((line) => line.y) ?? [];
    expect(ys).toHaveLength(3);
    expect(new Set(shape?.lines?.map((line) => line.x)).size).toBe(1);
    expect(ys).toEqual([...ys].sort((a, b) => a - b));
    expect(page?.fullText).toContain("가나다");
  });

  it("closes up a column too long for the box", () => {
    const { shape } = stacked("abcdefghijklmnopqrstuvwxyz", 100);
    const last = shape?.lines?.at(-1);
    expect((last?.y ?? 0) + (last?.height ?? 0)).toBeLessThanOrEqual(
      (shape?.y ?? 0) + (shape?.height ?? 0),
    );
  });
});

describe("#3715 table inside a box of stacked letters", () => {
  it("stacks the text of its cells too", () => {
    const textbox = parseTextbox(
      '<wps:txbx><w:txbxContent><w:p><w:r><w:t>top</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>cell</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:txbxContent></wps:txbx><wps:bodyPr vert="wordArtVert"/>',
    );
    if (!textbox) throw new Error("no box");
    textbox.tables = [parseDocxTable(textbox.tableXml[0] ?? "", () => parsedDocx(["cell"]).blocks)];
    const shape = { kind: "shape", shapeType: "rect", widthPt: 60, heightPt: 200, textbox };
    const page = layoutDocxDocument(parsedDocx([""], { blocks: [shape as never] })).pages[0];
    expect(page?.fullText).toContain("top");
    expect(page?.fullText).toContain("cell");
  });
});
