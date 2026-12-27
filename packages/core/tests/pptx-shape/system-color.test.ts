import { expect, it } from "vitest";
import { parseThemeColors, resolveDrawingColor } from "../../src/adapters/pptx/pptx-theme.js";

it("#2789 uses deterministic system colors without overriding a valid lastClr", () => {
  const theme = parseThemeColors("");
  expect(resolveDrawingColor('<a:sysClr val="highlight"/>', theme)).toBe("#0078d7");
  expect(resolveDrawingColor('<a:sysClr val="windowText" lastClr="invalid"/>', theme)).toBe(
    "#000000",
  );
  expect(resolveDrawingColor('<a:sysClr val="highlight" lastClr="C00000"/>', theme)).toBe(
    "#c00000",
  );
  expect(resolveDrawingColor('<a:sysClr val="unknown"/>', theme)).toBeNull();
  expect(
    resolveDrawingColor('<a:sysClr val="highlight"><a:alpha val="50000"/></a:sysClr>', theme),
  ).toBe("rgba(0, 120, 215, 0.5)");
});

it("#2789 applies system color fallback inside a theme scheme", () => {
  const theme = parseThemeColors(
    '<a:clrScheme><a:accent1><a:sysClr val="highlight"/></a:accent1></a:clrScheme>',
  );
  expect(resolveDrawingColor('<a:schemeClr val="accent1"/>', theme)).toBe("#0078d7");
});
