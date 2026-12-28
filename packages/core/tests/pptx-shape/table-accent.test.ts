import { expect, it } from "vitest";
import { parseGraphicTable } from "../../src/adapters/pptx/pptx-helpers.js";
import { resolvePptxTablePalette } from "../../src/adapters/pptx/pptx-table-render.js";
import { parseThemeColors } from "../../src/adapters/pptx/pptx-theme.js";

it("#2798 resolves the table's medium style against the document accent", () => {
  const theme = parseThemeColors(
    '<a:clrScheme><a:accent1><a:srgbClr val="4F81BD"/></a:accent1></a:clrScheme>',
  );
  const table = parseGraphicTable(
    "<a:tbl><a:tblPr><a:tableStyleId>{5c22544a-7ee6-4342-b048-85bdc9fd1c3a}</a:tableStyleId></a:tblPr><a:tr><a:tc/></a:tr></a:tbl>",
    { x: 0, y: 0, width: 100, height: 40 },
    theme,
  );
  const { tableStyleId, tableStyleAccent } = table ?? {};
  expect(resolvePptxTablePalette(tableStyleId, tableStyleAccent)).toMatchObject({
    headerFill: "#4f81bd",
    defaultFill: "#dce6f2",
    bandFill: "#b9cde5",
  });
});
