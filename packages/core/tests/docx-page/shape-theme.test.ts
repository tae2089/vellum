import { describe, expect, it } from "vitest";
import { extractShapeFromRun } from "../../src/adapters/docx/docx-notes.js";
import { themeShapes } from "../../src/adapters/docx/docx-page/shape-colors.js";

const theme =
  '<a:theme><a:clrScheme><a:accent1><a:srgbClr val="00AA00"/></a:accent1><a:lt1><a:srgbClr val="FFEEDD"/></a:lt1></a:clrScheme></a:theme>';
const wsp =
  '<wps:wsp><wps:spPr></wps:spPr><wps:style><a:fillRef idx="1"><a:schemeClr val="accent1"/></a:fillRef><a:fontRef idx="minor"><a:schemeClr val="lt1"/></a:fontRef></wps:style><wps:txbx><w:txbxContent><w:p><w:r><w:t>x</w:t></w:r></w:p></w:txbxContent></wps:txbx></wps:wsp>';

describe("#2555 shape colors from the document theme", () => {
  it("recolors shapes wherever they sit", () => {
    const shape = extractShapeFromRun(wsp) as NonNullable<
      ReturnType<typeof extractShapeFromRun>
    > & {
      textbox: { paragraphs: { runs: { style: { color: string } }[] }[] };
    };
    themeShapes([{ kind: "paragraph", runs: [{ style: { inline: shape } }] }], theme);
    expect(shape.fill).toBe("#00aa00");
    expect(shape.textbox.paragraphs[0]?.runs[0]?.style.color).toBe("#ffeedd");
  });
});
