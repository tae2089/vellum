import { describe, expect, it } from "vitest";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import { extractShapeFromRun } from "../../src/adapters/docx/docx-notes.js";
import { parseBodySections } from "../../src/adapters/docx/docx-sections.js";
import { DEFAULT_PAGE_SETUP, type DocxTable } from "../../src/adapters/docx/docx-types.js";
import { parsedDocx } from "./parsed-docx.js";

const long = "a very long cell text that has to wrap inside its own column";
const table = (): DocxTable =>
  ({
    kind: "table",
    colWidths: [80, 80],
    rows: [[long, "right"].map((text) => ({ paragraphs: parsedDocx([text]).blocks, colSpan: 1 }))],
  }) as unknown as DocxTable;
const white = '<a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill>';
const outline = '<a:ln w="9525"><a:solidFill><a:srgbClr val="000000"/></a:solidFill></a:ln>';
const tbl = "<w:tbl><w:tr><w:tc><w:p><w:r><w:t>x</w:t></w:r></w:p></w:tc></w:tr></w:tbl>";
const paragraph = (spPr: string) =>
  `<w:p><w:r><w:drawing><wps:wsp><wps:spPr><a:xfrm><a:ext cx="2540000" cy="2540000"/></a:xfrm>${spPr}</wps:spPr><wps:txbx><w:txbxContent>${tbl}<w:p><w:r><w:t>after</w:t></w:r></w:p></w:txbxContent></wps:txbx></wps:wsp></w:drawing></w:r></w:p>`;

function parse(spPr: string) {
  let tables = 0;
  const { blocks } = parseBodySections(
    paragraph(spPr),
    DEFAULT_PAGE_SETUP,
    (xml) => {
      const shape = extractShapeFromRun(xml);
      return { blocks: shape ? [shape] : [] };
    },
    () => {
      tables++;
      return table();
    },
  );
  return { blocks, tables };
}

describe("#2596 a painted text box that holds a table", () => {
  it("lays the table out inside the box and wraps its cells", () => {
    const doc = parsedDocx([]);
    doc.blocks.push(...parse(`${white}${outline}`).blocks);
    const [page] = layoutDocxDocument(doc).pages;
    expect(page?.cells).toEqual([]);
    const shape = page?.shapes[0];
    const [left, right] = shape?.cells ?? [];
    expect(left?.lines.length).toBeGreaterThan(2);
    expect(right?.x).toBe((left?.x ?? 0) + (left?.width ?? 0));
    for (const line of left?.lines ?? [])
      for (const run of line.runs)
        expect(line.x + run.x + run.width).toBeLessThanOrEqual(right?.x ?? 0);
    // The paragraph after the table starts below it.
    expect(shape?.lines?.[0]?.y).toBeGreaterThanOrEqual((left?.y ?? 0) + (left?.height ?? 0));
    expect(page?.fullText).toContain("right");
  });

  it("treats a fill or an outline as painted and leaves a bare box to the body", () => {
    for (const spPr of [white, outline]) expect(parse(spPr).blocks[0]?.kind).toBe("shape");
    expect(parse("<a:noFill/>").blocks.some((block) => block.kind === "table")).toBe(true);
  });
});

describe("#2596 text boxes beside a box with a table", () => {
  const box = (spPr: string, content: string) =>
    `<wps:wsp><wps:spPr><a:xfrm><a:ext cx="2540000" cy="1270000"/></a:xfrm>${spPr}</wps:spPr><wps:txbx><w:txbxContent>${content}</w:txbxContent></wps:txbx></wps:wsp>`;
  const text = (value: string) => `<w:p><w:r><w:t>${value}</w:t></w:r></w:p>`;
  const withTable = (mark: string) =>
    `<w:tbl><w:tr><w:tc>${text(mark)}</w:tc></w:tr></w:tbl>${text("after")}`;

  /** The cell texts each laid-out shape of a one-paragraph body holds. */
  function cellTexts(xml: string) {
    const { blocks } = parseBodySections(
      xml,
      DEFAULT_PAGE_SETUP,
      (pXml) => ({
        blocks: [...pXml.matchAll(/<w:drawing>[\s\S]*?<\/w:drawing>/g)].flatMap(
          (drawing) => extractShapeFromRun(drawing[0]) ?? [],
        ),
      }),
      (tblXml) => {
        const parsed = table();
        const [cell] = parsed.rows[0] ?? [];
        const own = /<w:t>([^<]*)<\/w:t>/.exec(tblXml)?.[1] ?? "";
        if (cell) cell.paragraphs = parsedDocx([own]).blocks as typeof cell.paragraphs;
        return parsed;
      },
    );
    const doc = parsedDocx([]);
    doc.blocks.push(...blocks);
    const shapes = layoutDocxDocument(doc).pages[0]?.shapes ?? [];
    return shapes.map((shape) => shape.cells?.[0]?.lines[0]?.runs[0]?.text);
  }

  it("keeps the table when an unpainted box comes first in the paragraph", () => {
    const drawings = [box("", text("plain")), box(white, withTable("mine"))]
      .map((wsp) => `<w:r><w:drawing>${wsp}</w:drawing></w:r>`)
      .join("");
    expect(cellTexts(`<w:p>${drawings}</w:p>`)).toEqual([undefined, "mine"]);
  });

  it("gives each box of a group its own table", () => {
    const xfrm =
      '<a:xfrm><a:off x="0" y="0"/><a:ext cx="100" cy="100"/><a:chOff x="0" y="0"/><a:chExt cx="100" cy="100"/></a:xfrm>';
    const group = `<wp:extent cx="2540000" cy="1270000"/><wpg:wgp><wpg:grpSpPr>${xfrm}</wpg:grpSpPr>${box(white, withTable("first"))}${box(white, withTable("second"))}</wpg:wgp>`;
    expect(cellTexts(`<w:p><w:r><w:drawing>${group}</w:drawing></w:r></w:p>`)).toEqual([
      "first",
      "second",
    ]);
  });
});
