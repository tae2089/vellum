import { expect, it } from "vitest";
import { cellPaint } from "../../src/adapters/pptx/pptx-table-paint.js";
import { parseThemeColors } from "../../src/adapters/pptx/pptx-theme.js";

it("#2775 keeps explicit cell noFill distinct from missing fill and a noFill border", () => {
  const theme = parseThemeColors("");
  expect(cellPaint("", theme)).not.toHaveProperty("noFill");
  expect(cellPaint("<a:lnL><a:noFill/></a:lnL>", theme)).toEqual({ borders: { left: null } });
  expect(cellPaint("<a:lnL><a:noFill/></a:lnL><a:noFill/>", theme)).toEqual({
    noFill: true,
    borders: { left: null },
  });
});
