import { expect, it } from "vitest";
import { builtinTableStyles } from "../../src/adapters/pptx/pptx-shape/table-style-ids.js";
import {
  DEFAULT_TABLE_PALETTE,
  resolveTableStyleAccent,
} from "../../src/adapters/pptx/pptx-shape/table-styles.js";
import { resolvePptxTablePalette } from "../../src/adapters/pptx/pptx-table-render.js";
import { parseThemeColors } from "../../src/adapters/pptx/pptx-theme.js";

it.each([
  ["7E9639D4-E3E2-4D34-9284-5A2195B3D0D7", "#000000", "", "outline"],
  ["616DA210-FB5B-4158-B5E0-FEB733F419BA", "", "", "grid"],
  ["793D81CF-94F2-401A-BA57-92F5A7B2D0C5", "#000000", "#ffffff", "row-grid"],
  ["8EC20E35-A176-4012-BC5E-935CFFF8708E", "#000000", "#ffffff", "horizontal-outline"],
  ["D7AC3CCA-C797-4891-BE02-D94E43425B78", "#cccccc", "#cccccc", "grid"],
  ["5202B0CA-FC54-4496-8BCA-5EF66A818D29", "#000000", "#cccccc", "none"],
])("#2797 resolves the %s table style family", (id, headerFill, defaultFill, borderMode) => {
  expect(resolvePptxTablePalette(`{${id}}`)).toMatchObject({ headerFill, defaultFill, borderMode });
});

it("#2797 does not fall back to generic blue for any of the 74 built-in GUIDs", () => {
  expect(builtinTableStyles.size).toBe(74);
  for (const id of builtinTableStyles.keys()) {
    expect(resolvePptxTablePalette(id)).not.toBe(DEFAULT_TABLE_PALETTE);
  }
});

it("#2797 picks an accent for a themed variant not previously supported", () => {
  const id = "{d113a9d2-9d6b-4929-aa2d-f23b5ee8cbe7}";
  const theme = parseThemeColors(
    '<a:clrScheme><a:accent1><a:srgbClr val="C00000"/></a:accent1></a:clrScheme>',
  );
  const accent = resolveTableStyleAccent(id, theme);
  expect(accent).toBe("#c00000");
  expect(resolvePptxTablePalette(id, accent)).toMatchObject({
    tableFill: "#c00000",
    bandFill: "rgba(255, 255, 255, 0.2)",
  });
});
