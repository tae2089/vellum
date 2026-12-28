import { describe, expect, it } from "vitest";
import { parseBodySections } from "../../src/adapters/docx/docx-sections.js";

const style =
  '<wps:style><a:lnRef idx="2"><a:schemeClr val="accent1"/></a:lnRef><a:fillRef idx="1"><a:schemeClr val="accent1"/></a:fillRef></wps:style>';

/** How many tables of one box were let out into the body. */
function outerTables(spPr: string, styled: string, place = "anchor", rows = 1) {
  const row = "<w:tr><w:tc><w:p><w:r><w:t>cell</w:t></w:r></w:p></w:tc></w:tr>".repeat(rows);
  const xml = `<w:p><w:r><w:drawing><wp:${place}><wps:wsp><wps:spPr>${spPr}</wps:spPr>${styled}<wps:txbx><w:txbxContent><w:tbl>${row}</w:tbl></w:txbxContent></wps:txbx></wps:wsp></wp:${place}></w:drawing></w:r></w:p>`;
  const setup = {
    widthPt: 595,
    heightPt: 842,
    marginTop: 72,
    marginRight: 72,
    marginBottom: 72,
    marginLeft: 72,
  };
  const { blocks } = parseBodySections(
    xml,
    setup,
    () => ({ blocks: [] }),
    () => ({ kind: "table", rows: [] }) as never,
  );
  return blocks.filter((block) => block.kind === "table").length;
}

describe("#3426 text box painted by its style, with a table", () => {
  it("keeps the table inside the box", () => {
    expect(outerTables("", style)).toBe(0);
  });

  // Boxes that already behaved: an explicit fill stays whole, an unpainted box lets its table out.
  it("keeps the other boxes as they were", () => {
    expect(outerTables('<a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill>', "")).toBe(0);
    expect(outerTables("", "", "inline")).toBe(1);
    expect(outerTables("<a:noFill/><a:ln><a:noFill/></a:ln>", style, "inline")).toBe(1);
  });
});

describe("#3546 unpainted floating text box with a table", () => {
  it("keeps the table at the box, unless it could not fit a page", () => {
    expect(outerTables("", "")).toBe(0);
    expect(outerTables("", "", "anchor", 40)).toBe(1);
  });
});
