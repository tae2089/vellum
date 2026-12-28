import { expect, it } from "vitest";
import { parseGraphicTable } from "../../src/adapters/pptx/pptx-helpers.js";
import { parseThemeColors } from "../../src/adapters/pptx/pptx-theme.js";

it("#2850 parses the table's own background independently of cell fills", () => {
  const table = parseGraphicTable(
    `<a:tbl>
    <a:tblPr><a:solidFill><a:schemeClr val="accent2"/></a:solidFill></a:tblPr>
    <a:tr h="508000"><a:tc><a:tcPr><a:solidFill><a:srgbClr val="C00000"/></a:solidFill></a:tcPr></a:tc></a:tr>
  </a:tbl>`,
    { x: 0, y: 0, width: 80, height: 40 },
    parseThemeColors(""),
  );
  expect(table).toMatchObject({ backgroundColor: "#f97316", cells: [[{ fillColor: "#c00000" }]] });
});
