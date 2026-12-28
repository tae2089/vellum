import { describe, expect, it } from "vitest";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import { parseTextbox } from "../../src/adapters/docx/docx-page/textbox.js";
import { parseDocxTable } from "../../src/adapters/docx/docx-table-parser.js";
import { parsedDocx } from "./parsed-docx.js";

function boxed(rot: number, vert?: string, align?: string) {
  const textbox = parseTextbox(
    `<wps:txbx><w:txbxContent><w:p>${align ? `<w:pPr><w:jc w:val="${align}"/></w:pPr>` : ""}<w:r><w:t>sideways words</w:t></w:r></w:p></w:txbxContent></wps:txbx><wps:bodyPr${vert ? ` vert="${vert}"` : ""}/>`,
  );
  const shape = {
    kind: "shape",
    shapeType: "rect",
    widthPt: 60,
    heightPt: 160,
    text: "sideways words",
    textbox,
    ...(rot ? { rot } : {}),
    ...(vert ? { vertical: vert !== "vert270" } : {}),
  };
  const page = layoutDocxDocument(parsedDocx([""], { blocks: [shape as never] })).pages[0];
  const laid = page?.shapes[0];
  const spans = page?.spans ?? [];
  return { laid, spans, text: spans.map((span) => span.text).join(""), page };
}

describe("#3414 rotated and vertical text boxes", () => {
  it("lays out searchable text in a rotated box", () => {
    const { laid, spans, text, page } = boxed(90);
    expect(laid?.lines?.length).toBeGreaterThan(1);
    expect(text).toContain("sideways");
    // Characters run down the page, turned with the box.
    expect((spans[1]?.rect.top ?? 0) > (spans[0]?.rect.top ?? 0)).toBe(true);
    expect((spans[0] as { angle?: number }).angle).toBe(90);
    expect(page?.fullText).toContain("sideways");
  });

  it("wraps vertical text along the height of the box", () => {
    for (const [vert, direction] of [
      ["eaVert", "tbRl"],
      ["vert270", "btLr"],
    ]) {
      const { laid, spans, text } = boxed(0, vert);
      expect(laid?.cells?.[0]?.textDirection).toBe(direction);
      expect(text).toContain("sideways");
      expect(spans[0]?.rect.top).not.toBe(spans[1]?.rect.top);
    }
  });

  it("centers a centered paragraph along the height of the box", () => {
    const { laid } = boxed(0, "eaVert", "center");
    const run = laid?.cells?.[0]?.lines[0]?.runs[0];
    expect(run?.x).toBeGreaterThan(10);
  });

  it("keeps the search boxes of a rotated vertical box inside what it paints", () => {
    const { laid, spans, page } = boxed(90, "eaVert");
    if (!laid || !page) throw new Error("no shape");
    for (const { rect } of spans) {
      // Turned by 90°, the box covers height × width around its middle.
      const x = (rect.left + rect.width / 2) * page.width - (laid.x + laid.width / 2);
      const y = (rect.top + rect.height / 2) * page.height - (laid.y + laid.height / 2);
      expect(Math.abs(x)).toBeLessThanOrEqual(laid.height / 2);
      expect(Math.abs(y)).toBeLessThanOrEqual(laid.width / 2);
    }
    expect(spans.length).toBeGreaterThan(5);
  });

  // The common box is laid out as before.
  it("keeps an upright box as whole runs", () => {
    const { laid, spans } = boxed(0);
    expect(laid?.cells).toBeUndefined();
    expect(spans[0]?.text.length).toBeGreaterThan(1);
  });
});

describe("#3543 vertical text box with a table", () => {
  it("turns the table and its text with the box", () => {
    const textbox = parseTextbox(
      '<wps:txbx><w:txbxContent><w:p><w:r><w:t>intro</w:t></w:r></w:p></w:txbxContent></wps:txbx><wps:bodyPr vert="eaVert"/>',
    );
    if (!textbox) throw new Error("no box");
    const table = parseDocxTable(
      '<w:tbl><w:tblGrid><w:gridCol w:w="1200"/></w:tblGrid><w:tr><w:tc><w:p><w:r><w:t>cell</w:t></w:r></w:p></w:tc></w:tr></w:tbl>',
      () => parsedDocx(["cellword"]).blocks,
    );
    textbox.tables = [table];
    textbox.paragraphs.push({
      ...(textbox.paragraphs[0] as never),
      runs: [{ text: "\uE00E0", style: textbox.paragraphs[0]?.runs[0]?.style as never }],
    });
    const shape = { kind: "shape", shapeType: "rect", widthPt: 100, heightPt: 160, textbox };
    const page = layoutDocxDocument(parsedDocx([""], { blocks: [shape as never] })).pages[0];
    const cells = page?.shapes[0]?.cells ?? [];
    const texts = cells.filter((c) => c.lines.length);
    expect(texts.map((c) => c.textDirection)).toEqual(["tbRl", "tbRl"]);
    // The table is as tall as the column it was wide, and stands left of the first line.
    const box = cells.find((c) => !c.lines.length);
    expect(box?.height).toBeGreaterThan(box?.width ?? 0);
    expect(texts[1]?.x).toBeLessThan(texts[0]?.x ?? 0);
  });
});
