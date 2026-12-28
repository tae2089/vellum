import { describe, expect, it } from "vitest";
import { extractShapeFromRun } from "../../src/adapters/docx/docx-notes.js";

const style =
  '<wps:style><a:lnRef idx="2"><a:schemeClr val="accent1"><a:shade val="50000"/></a:schemeClr></a:lnRef><a:fillRef idx="1"><a:schemeClr val="accent1"/></a:fillRef><a:effectRef idx="0"><a:schemeClr val="accent1"/></a:effectRef><a:fontRef idx="minor"><a:schemeClr val="lt1"/></a:fontRef></wps:style>';
const shape = (props: string) =>
  extractShapeFromRun(
    `<wps:wsp><wps:spPr>${props}</wps:spPr>${style}<wps:txbx><w:txbxContent><w:p><w:r><w:t>x</w:t></w:r></w:p></w:txbxContent></wps:txbx></wps:wsp>`,
  ) as ReturnType<typeof extractShapeFromRun> & {
    textbox?: { paragraphs: { runs: { style: { color: string } }[] }[] };
  };

describe("#2555 shape style references", () => {
  it("fills, outlines and colors text from wps:style", () => {
    const styled = shape("");
    expect(styled?.fill).toBe("#4472c4");
    expect(styled?.stroke).toBeDefined();
    expect(styled?.textbox?.paragraphs[0]?.runs[0]?.style.color).toBe("#ffffff");
  });

  it("lets the shape's own properties win", () => {
    const own = shape(
      '<a:noFill/><a:ln><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill></a:ln>',
    );
    expect([own?.fill, own?.stroke]).toEqual([undefined, "#ff0000"]);
    expect(shape("<a:ln><a:noFill/></a:ln>")?.stroke).toBeUndefined();
  });
});
